import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { AppEvent, RateLimitInfo } from '@af/shared';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { EventBus } from '../src/events/bus.ts';
import { SessionManager, CONTINUE_TEXT } from '../src/sessions/manager.ts';
import type { AccountPort } from '../src/accounts/service.ts';
import { FakeRunner, tick } from './fake-runner.ts';

class FakeAccounts implements AccountPort {
  activeId = 'A';
  auto = true;
  dirs: Record<string, string | null> = { A: null, B: '/acc/B', C: '/acc/C' };
  limited = new Set<string>();
  loggedOut = new Set<string>();
  usage: [string, RateLimitInfo][] = [];
  active() { return { id: this.activeId, configDir: this.dirs[this.activeId] }; }
  autoSwitch() { return this.auto; }
  label(id: string) { return `acc-${id}`; }
  count() { return Object.keys(this.dirs).length; }
  recordUsage(id: string, info: RateLimitInfo) { this.usage.push([id, info]); }
  markLimited(id: string) { this.limited.add(id); return '2026-09-29T08:00:00.000Z'; }
  pickTarget(from: string) {
    if (this.activeId !== from && !this.limited.has(this.activeId)) return { id: this.activeId, label: this.label(this.activeId) };
    const next = Object.keys(this.dirs).find((id) => id !== from && !this.limited.has(id));
    return next ? { id: next, label: this.label(next) } : null;
  }
  setActive(id: string) { this.activeId = id; }
  vendorOf() { return 'claude' as const; }
  hasUsable() { return true; }
  earliestReset() { return '2026-09-29T08:00:00.000Z'; }
  configDirOf(id: string) { return this.dirs[id] ?? null; }
  expired = new Set<string>();
  markExpired(id: string) { if (this.expired.has(id)) return false; this.expired.add(id); return true; }
  clearExpired(id: string) { return this.expired.delete(id); }
  usability(id: string) {
    if (!(id in this.dirs)) return null;
    return this.loggedOut.has(id) ? 'logged-out' as const : this.limited.has(id) ? 'limited' as const : 'ok' as const;
  }
  defaultVendor() { return 'claude' as const; }
  setDefaultVendor() {}
}

const REJECTED: RateLimitInfo = { status: 'rejected', window: 'five_hour', resetsAt: '2026-09-29T08:00:00.000Z', fiveHour: { used: 1, resetsAt: '2026-09-29T08:00:00.000Z' }, week: null };
const OK: RateLimitInfo = { status: 'allowed', window: 'five_hour', resetsAt: null, fiveHour: { used: 0.3, resetsAt: '2026-09-29T08:00:00.000Z' }, week: null };

let repo: Repo, bus: EventBus, runner: FakeRunner, mgr: SessionManager, acc: FakeAccounts, events: AppEvent[], projectId: string;
beforeEach(() => {
  repo = new Repo(openDb(':memory:')); bus = new EventBus(repo); runner = new FakeRunner(); acc = new FakeAccounts();
  mgr = new SessionManager({ repo, bus, runner, accounts: acc });
  events = []; bus.subscribe((e) => events.push(e));
  projectId = repo.upsertProject('/work/web').id;
});
const settle = async () => { for (let i = 0; i < 10; i++) await tick(); };
const hitLimit = (h = runner.last, sid?: string) => {
  h.q.push({ kind: 'rateLimit', info: REJECTED });
  h.emit({ t: 'turn.finished', sessionId: sid ?? '', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, durationMs: 1, isError: true });
};
/** A single microtask hop — unlike `tick()` (a setImmediate macrotask), this doesn't drain the whole
 *  microtask queue, so it can land a test right in the middle of a chain of internally-awaited promises. */
const microtick = () => Promise.resolve();

describe('SessionManager × accounts', () => {
  it('launches with the active account config dir and records the session accountId', async () => {
    acc.activeId = 'B';
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    expect(runner.starts[0].opts.configDir).toBe('/acc/B');
    expect(repo.getSession(s.id)!.accountId).toBe('B');
  });

  it('records usage against the session account even after the active account changed', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    acc.activeId = 'B';
    runner.last.q.push({ kind: 'rateLimit', info: OK });
    await settle();
    expect(acc.usage).toEqual([['A', OK]]);
    expect(repo.getSession(s.id)!.accountId).toBe('A');
  });

  it('on a rejected limit: marks the account, switches, resumes with the continue message and a notice', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-1' });
    hitLimit(runner.last, s.id);
    await settle();
    expect(acc.limited.has('A')).toBe(true);
    expect(acc.activeId).toBe('B');
    expect(runner.starts).toHaveLength(2);
    expect(runner.starts[1].opts).toMatchObject({ resumeId: 'c-1', configDir: '/acc/B', prompt: { text: CONTINUE_TEXT } });
    expect(repo.getSession(s.id)).toMatchObject({ state: 'running', accountId: 'B' });
    expect(events).toContainEqual(expect.objectContaining({ t: 'account.switched', sessionId: s.id, fromLabel: 'acc-A', toLabel: 'acc-B', window: 'five_hour' }));
    expect(events).toContainEqual(expect.objectContaining({ t: 'message.user', sessionId: s.id, text: CONTINUE_TEXT }));
  });

  it('also switches when the process exits right after the rejection (no result line)', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.q.push({ kind: 'rateLimit', info: REJECTED });
    runner.last.exit(1, ['limit']);
    await settle();
    expect(runner.starts).toHaveLength(2);
    expect(repo.getSession(s.id)!.accountId).toBe('B');
  });

  it('with auto-switch off: session goes to error with the reset time, no relaunch', async () => {
    acc.auto = false;
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    hitLimit(runner.last, s.id);
    await settle();
    expect(runner.starts).toHaveLength(1);
    expect(repo.getSession(s.id)).toMatchObject({ state: 'error' });
    expect(repo.getSession(s.id)!.lastError).toMatch(/Account acc-A hit its limit/);
  });

  it('when every account is limited: error, no relaunch', async () => {
    acc.limited = new Set(['B', 'C']);
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    hitLimit(runner.last, s.id);
    await settle();
    expect(runner.starts).toHaveLength(1);
    expect(repo.getSession(s.id)!.lastError).toMatch(/All accounts have hit their limit/);
  });

  it('caps auto-resumes at the number of accounts, and a successful turn resets the counter', async () => {
    acc.pickTarget = () => ({ id: 'B', label: 'acc-B' }); // a target that keeps failing
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    for (let i = 0; i < 4; i++) { hitLimit(runner.last, s.id); await settle(); }
    expect(runner.starts).toHaveLength(4); // 1 launch + 3 resumes (count() = 3), the 4th limit errors out
    expect(repo.getSession(s.id)!.state).toBe('error');
  });

  it('two sessions hitting the limit together both land on the same target', async () => {
    const s1 = mgr.create({ projectId, prompt: { text: 'a' } });
    const h1 = runner.last;
    const s2 = mgr.create({ projectId, prompt: { text: 'b' } });
    const h2 = runner.last;
    hitLimit(h1, s1.id); hitLimit(h2, s2.id);
    await settle();
    expect(repo.getSession(s1.id)!.accountId).toBe('B');
    expect(repo.getSession(s2.id)!.accountId).toBe('B');
  });

  it('accountInUse reflects live sessions only', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    expect(mgr.accountInUse('A')).toBe(true);
    await mgr.close(s.id);
    expect(mgr.accountInUse('A')).toBe(false);
  });

  it('send() racing an in-flight switch waits for it instead of double-launching', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    hitLimit(runner.last, s.id);
    // Let the pump consume the rejection and the turn.finished far enough to arm the switch (the process
    // is stopped, `switching` is set) — but not so far that the relaunch has already happened.
    await microtick(); await microtick();
    const sendPromise = mgr.send(s.id, { text: 'x' });
    await settle();
    await sendPromise;
    expect(runner.starts).toHaveLength(2); // no extra launch from send()'s own catch path
    expect(runner.starts[1].h.sent.map((i) => i.text)).toEqual([CONTINUE_TEXT, 'x']); // reaches the new handle, after the continue message
  });

  it('two rejected rateLimit events plus an exit from the same dying process still only switch once', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    const h = runner.last;
    hitLimit(h, s.id); // 1st rejection + turn.finished(isError) — arms and triggers the switch
    h.q.push({ kind: 'rateLimit', info: REJECTED }); // a 2nd rejection from the same (now closing) process
    h.exit(1, ['limit']); // the process actually exits
    await settle();
    expect(runner.starts).toHaveLength(2); // exactly one relaunch, not two
    expect(events.filter((e) => e.t === 'account.switched')).toHaveLength(1);
    expect(repo.getSession(s.id)!.accountId).toBe('B');
  });

  it('a relaunch failure during the switch lands the session in error, not an unhandled rejection', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      runner.throwOnStart = new Error('spawn ENOENT');
      hitLimit(runner.last, s.id);
      await settle();
      expect(runner.starts).toHaveLength(1); // the relaunch attempt failed — no 2nd entry recorded
      expect(repo.getSession(s.id)).toMatchObject({ state: 'error' });
      expect(repo.getSession(s.id)!.lastError).toMatch(/spawn ENOENT/);
      expect(err).toHaveBeenCalledWith('[sessions] auto-switch failed', expect.any(Error));
    } finally { err.mockRestore(); }
  });

  it('a rejection followed by a successful turn marks the account limited but does not switch', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    const h = runner.last;
    h.q.push({ kind: 'rateLimit', info: REJECTED }); // e.g. a window the app does not model
    h.emit({ t: 'turn.finished', sessionId: s.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, durationMs: 1, isError: false });
    await settle();
    expect(acc.limited.has('A')).toBe(true);
    expect(acc.activeId).toBe('A');
    expect(runner.starts).toHaveLength(1);
    expect(events.some((e) => e.t === 'account.switched')).toBe(false);
    expect(events.some((e) => e.t === 'message.user' && e.text === CONTINUE_TEXT)).toBe(false);
    expect(repo.getSession(s.id)).toMatchObject({ state: 'idle', accountId: 'A' });
    // The armed rejection was consumed: a later error turn / exit on the same process does not switch either.
    h.emit({ t: 'turn.finished', sessionId: s.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, durationMs: 1, isError: true });
    h.exit(1, ['boom']);
    await settle();
    expect(runner.starts).toHaveLength(1);
  });

  it('shutdown while a rejected turn is pending does not relaunch the session', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.q.push({ kind: 'rateLimit', info: REJECTED });
    await settle(); // rejection armed, turn not finished yet
    await mgr.shutdown();
    await settle();
    expect(runner.starts).toHaveLength(1);
    expect(mgr.isLive(s.id)).toBe(false);
    expect(acc.limited.has('A')).toBe(true); // still recorded as limited
  });

  it('shutdown racing an in-flight switch does not relaunch the session', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    hitLimit(runner.last, s.id);
    await microtick(); await microtick(); // switch armed, its close() in progress
    await mgr.shutdown();
    await settle();
    expect(runner.starts).toHaveLength(1);
    expect(mgr.isLive(s.id)).toBe(false);
    expect(acc.limited.has('A')).toBe(true);
  });

  it('a user close() after a rejection does not relaunch the session', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.q.push({ kind: 'rateLimit', info: REJECTED });
    await settle();
    await mgr.close(s.id);
    await settle();
    expect(runner.starts).toHaveLength(1);
    expect(repo.getSession(s.id)).toMatchObject({ state: 'suspended', accountId: 'A' });
    expect(acc.limited.has('A')).toBe(true);
    expect(events.some((e) => e.t === 'message.user' && e.text === CONTINUE_TEXT)).toBe(false);
  });

  it('a user close() racing an in-flight switch does not relaunch; the next send() still works', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    hitLimit(runner.last, s.id);
    await microtick(); await microtick();
    await mgr.close(s.id);
    await settle();
    expect(runner.starts).toHaveLength(1);
    expect(mgr.isLive(s.id)).toBe(false);
    await mgr.send(s.id, { text: 'again' });
    expect(runner.starts).toHaveLength(2);
    expect(runner.starts[1].opts.prompt).toEqual({ text: 'again' });
  });

  it('without an accounts port behaves exactly as before (no configDir, accountId null)', () => {
    const plain = new SessionManager({ repo, bus, runner });
    const s = plain.create({ projectId, prompt: { text: 'a' } });
    expect(runner.last).toBeDefined();
    expect(runner.starts.at(-1)!.opts.configDir ?? null).toBeNull();
    expect(repo.getSession(s.id)!.accountId).toBeNull();
  });
});

describe('SessionManager × per-session account', () => {
  const FIN = (sid: string, isError = false) => ({ t: 'turn.finished' as const, sessionId: sid, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, durationMs: 1, isError });
  /** A live session whose turn has ended (idle, not busy). */
  const idleSession = async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-1' });
    runner.last.emit(FIN(s.id));
    await settle();
    expect(repo.getSession(s.id)!.state).toBe('idle');
    return s.id;
  };

  it('setAccount on a live idle session stops it (no relaunch), pins; the next send resumes on that account', async () => {
    const id = await idleSession();
    const h = runner.last;
    const out = await mgr.setAccount(id, 'C');
    expect(h.closed).toBe(true);
    expect(mgr.isLive(id)).toBe(false);
    expect(runner.starts).toHaveLength(1);
    expect(out).toMatchObject({ id, accountId: 'C', accountPinned: true, state: 'suspended', lastError: null });
    expect(repo.getSession(id)).toMatchObject({ accountId: 'C', accountPinned: true });
    await mgr.send(id, { text: 'next' });
    expect(runner.starts).toHaveLength(2);
    expect(runner.starts[1].opts).toMatchObject({ configDir: '/acc/C', resumeId: 'c-1', prompt: { text: 'next' } });
    expect(repo.getSession(id)).toMatchObject({ state: 'running', accountId: 'C', accountPinned: true });
    expect(acc.activeId).toBe('A'); // the global default is untouched
    expect(events.some((e) => e.t === 'account.fallback')).toBe(false);
  });

  it('refreshAccount suspends idle live sessions of that account only; busy and other-account sessions untouched', async () => {
    const idleA = await idleSession();
    const hIdle = runner.last;
    const before = repo.getSession(idleA)!;
    const runningA = mgr.create({ projectId, prompt: { text: 'busy' } }).id;     // turn still in flight
    const hRun = runner.last;
    acc.activeId = 'B';
    const idleB = await idleSession();
    const hB = runner.last;
    await new Promise((r) => setTimeout(r, 5));
    expect(await mgr.refreshAccount('A')).toEqual([idleA]);
    expect(hIdle.closed).toBe(true);
    expect(mgr.isLive(idleA)).toBe(false);
    expect(repo.getSession(idleA)).toMatchObject({ state: 'suspended', lastError: null, needsReview: before.needsReview, updatedAt: before.updatedAt });
    expect(hRun.closed).toBe(false);
    expect(repo.getSession(runningA)!.state).toBe('running');
    expect(hB.closed).toBe(false);
    expect(mgr.isLive(idleB)).toBe(true);
    expect(runner.starts).toHaveLength(3);                                        // no relaunch
    expect(await mgr.refreshAccount('C')).toEqual([]);
  });

  it('refreshAccount logs a failed suspend and returns only the sessions that were suspended', async () => {
    const a1 = await idleSession();
    const a2 = await idleSession();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const real = mgr.suspend.bind(mgr);
    vi.spyOn(mgr, 'suspend').mockImplementation((id) => id === a1 ? Promise.reject(new Error('boom')) : real(id));
    expect(await mgr.refreshAccount('A')).toEqual([a2]);
    expect(err).toHaveBeenCalledWith(expect.stringContaining('suspend failed'), a1, expect.any(Error));
    err.mockRestore();
  });

  it('setAccount on a session with no process just pins it', async () => {
    const id = await idleSession();
    await mgr.close(id);
    const out = await mgr.setAccount(id, 'B');
    expect(out).toMatchObject({ accountId: 'B', accountPinned: true, state: 'suspended' });
    await mgr.send(id, { text: 'x' });
    expect(runner.starts.at(-1)!.opts.configDir).toBe('/acc/B');
  });

  it('setAccount keeps updatedAt (a pin is not activity)', async () => {
    const id = await idleSession();
    await mgr.close(id);
    const before = repo.getSession(id)!.updatedAt;
    await new Promise((r) => setTimeout(r, 5));
    expect(await mgr.setAccount(id, 'B')).toMatchObject({ accountPinned: true, updatedAt: before });
  });

  it('setAccount on the account the session already runs on (unpinned) just pins it, process kept', async () => {
    const id = await idleSession();
    const h = runner.last;
    expect(repo.getSession(id)).toMatchObject({ accountId: 'A', accountPinned: false });
    const out = await mgr.setAccount(id, 'A');
    expect(h.closed).toBe(false);
    expect(mgr.isLive(id)).toBe(true);
    expect(out).toMatchObject({ accountId: 'A', accountPinned: true, state: 'idle' });
  });

  it('setAccount refuses while running (409) or busy (409)', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    await expect(mgr.setAccount(s.id, 'B')).rejects.toMatchObject({ status: 409 });
    runner.last.emit(FIN(s.id));
    await settle();
    const busy = vi.spyOn(mgr, 'isBusy').mockReturnValue(true); // e.g. a background subagent still working
    await expect(mgr.setAccount(s.id, 'B')).rejects.toMatchObject({ status: 409 });
    busy.mockRestore();
    expect(mgr.isLive(s.id)).toBe(true);
    expect(repo.getSession(s.id)).toMatchObject({ accountId: 'A', accountPinned: false });
  });

  it('setAccount: unknown / logged-out account is 400, limited account is 409, unknown session 404', async () => {
    const id = await idleSession();
    acc.loggedOut.add('B'); acc.limited.add('C');
    await expect(mgr.setAccount(id, 'Z')).rejects.toMatchObject({ status: 400 });
    await expect(mgr.setAccount(id, 'B')).rejects.toMatchObject({ status: 400 });
    await expect(mgr.setAccount(id, 'C')).rejects.toMatchObject({ status: 409 });
    await expect(mgr.setAccount('nope', 'A')).rejects.toMatchObject({ status: 404 });
    expect(mgr.isLive(id)).toBe(true); // nothing was stopped
  });

  it.each([
    ['limited', (a: FakeAccounts) => a.limited.add('C')],
    ['logged-out', (a: FakeAccounts) => a.loggedOut.add('C')],
  ] as const)('pinned account %s at launch: falls back to active(), clears the pin, publishes account.fallback', async (reason, spoil) => {
    const id = await idleSession();
    await mgr.setAccount(id, 'C');
    spoil(acc);
    await mgr.send(id, { text: 'next' });
    expect(runner.starts).toHaveLength(2);
    expect(runner.starts[1].opts).toMatchObject({ configDir: null, resumeId: 'c-1' }); // A = active()
    expect(repo.getSession(id)).toMatchObject({ state: 'running', accountId: 'A', accountPinned: false });
    expect(events).toContainEqual(expect.objectContaining({ t: 'account.fallback', sessionId: id, fromLabel: 'acc-C', toLabel: 'acc-A', reason }));
  });

  it('a project default account wins over active() for new and unpinned sessions', async () => {
    repo.setProjectAccount(projectId, 'C');
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    expect(runner.starts[0].opts.configDir).toBe('/acc/C');
    expect(repo.getSession(s.id)).toMatchObject({ accountId: 'C', accountPinned: false });
  });

  it('an unusable project default falls back to active() silently', async () => {
    repo.setProjectAccount(projectId, 'C');
    acc.limited.add('C');
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    expect(runner.starts[0].opts.configDir).toBe(null);
    expect(repo.getSession(s.id)!.accountId).toBe('A');
    expect(events.some((e) => e.t === 'account.fallback')).toBe(false);
  });

  it('a pinned session ignores the project default', async () => {
    const id = await idleSession();
    await mgr.setAccount(id, 'B');
    repo.setProjectAccount(projectId, 'C');
    await mgr.send(id, { text: 'next' });
    expect(runner.starts.at(-1)!.opts.configDir).toBe('/acc/B');
  });

  it('an unpinned session keeps following active()', async () => {
    const id = await idleSession();
    await mgr.close(id);
    acc.activeId = 'B';
    await mgr.send(id, { text: 'x' });
    expect(runner.starts[1].opts.configDir).toBe('/acc/B');
    expect(repo.getSession(id)).toMatchObject({ accountId: 'B', accountPinned: false });
    expect(events.some((e) => e.t === 'account.fallback')).toBe(false);
  });

  it('a limit auto-switch on a pinned session moves it and clears the pin', async () => {
    const id = await idleSession();
    await mgr.setAccount(id, 'C');
    await mgr.send(id, { text: 'next' });
    hitLimit(runner.last, id);
    await settle();
    expect(acc.limited.has('C')).toBe(true);
    expect(runner.starts).toHaveLength(3);
    expect(runner.starts[2].opts).toMatchObject({ configDir: null, prompt: { text: CONTINUE_TEXT } });
    expect(repo.getSession(id)).toMatchObject({ state: 'running', accountId: 'A', accountPinned: false });
    expect(events.some((e) => e.t === 'account.fallback')).toBe(false); // account.switched already tells them
  });

  it('session.authFailed flags the account once, posts one account.expired, changes no state, is never logged', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    await settle();
    const fail = { t: 'session.authFailed' as const, sessionId: s.id };
    runner.last.emit(fail); runner.last.emit(fail);
    await settle();
    expect(events.filter((e) => e.t === 'account.expired')).toEqual([expect.objectContaining({ t: 'account.expired', sessionId: s.id, accountId: 'A', label: 'acc-A' })]);
    expect(acc.expired.has('A')).toBe(true);
    expect(repo.getSession(s.id)!.state).toBe('running');
    expect(events.some((e) => e.t === 'session.authFailed')).toBe(false);
    expect(repo.eventsSince(0).some((e) => (e as { t: string }).t === 'session.authFailed')).toBe(false);
  });

  it('a good turn clears the account expired flag; an error turn or the auth-failure turn itself does not', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    const fin = (isError: boolean) => runner.last.emit({ t: 'turn.finished', sessionId: s.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, durationMs: 1, isError });
    runner.last.emit({ t: 'session.authFailed', sessionId: s.id });
    fin(false);                                          // the "Not logged in" turn itself
    await settle();
    expect(acc.expired.has('A')).toBe(true);
    await mgr.send(s.id, { text: 'b' }); fin(true);
    await settle();
    expect(acc.expired.has('A')).toBe(true);
    await mgr.send(s.id, { text: 'c' }); fin(false);
    await settle();
    expect(acc.expired.has('A')).toBe(false);
  });

  it('a pinned session whose unusable account is also active() launches on it: no fallback, pin kept', async () => {
    const id = await idleSession();
    await mgr.setAccount(id, 'C');
    acc.activeId = 'C'; acc.limited.add('C');
    await mgr.send(id, { text: 'next' });
    expect(runner.starts.at(-1)!.opts).toMatchObject({ configDir: '/acc/C' });
    expect(repo.getSession(id)).toMatchObject({ accountId: 'C', accountPinned: true });
    expect(events.some((e) => e.t === 'account.fallback')).toBe(false);
  });

  it('refreshAccount: a session busy at re-login is suspended once its turn ends idle', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'busy' } });
    const h = runner.last;
    expect(await mgr.refreshAccount('A')).toEqual([]);
    expect(h.closed).toBe(false);
    h.emit(FIN(s.id));
    await settle();
    expect(h.closed).toBe(true);
    expect(repo.getSession(s.id)).toMatchObject({ state: 'suspended', lastError: null });
    expect(runner.starts).toHaveLength(1);                                         // no relaunch
    // consumed: the next turn of the relaunched process is left alone
    await mgr.send(s.id, { text: 'b' });
    runner.last.emit(FIN(s.id));
    await settle();
    expect(mgr.isLive(s.id)).toBe(true);
  });

  it('refreshAccount: a pending refresh is dropped when the busy session exits first', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'busy' } });
    await mgr.refreshAccount('A');
    runner.last.exit(0);
    await settle();
    await mgr.send(s.id, { text: 'b' });                                            // relaunch already has fresh creds
    runner.last.emit(FIN(s.id));
    await settle();
    expect(mgr.isLive(s.id)).toBe(true);
  });

  it('refreshAccount: a session still busy after its turn (background work) waits for a later idle turn end', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'busy' } });
    const h = runner.last;
    await mgr.refreshAccount('A');
    const busy = vi.spyOn(mgr, 'isBusy').mockReturnValue(true);
    h.emit(FIN(s.id));
    await settle();
    expect(h.closed).toBe(false);
    busy.mockRestore();
    await mgr.send(s.id, { text: 'b' });
    h.emit(FIN(s.id));
    await settle();
    expect(h.closed).toBe(true);
  });

  it('an auth-failed turn whose process exits before turn.finished does not block the next good turn', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.emit({ t: 'session.authFailed', sessionId: s.id });
    runner.last.exit(1, ['boom']);
    await settle();
    expect(acc.expired.has('A')).toBe(true);
    await mgr.send(s.id, { text: 'b' });
    runner.last.emit(FIN(s.id));
    await settle();
    expect(acc.expired.has('A')).toBe(false);
  });

  it('session.authFailed on a session without an account does nothing', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    await settle();
    repo.updateSession(s.id, { accountId: null });
    runner.last.emit({ t: 'session.authFailed', sessionId: s.id });
    await settle();
    expect(events.some((e) => e.t === 'account.expired')).toBe(false);
  });
});
