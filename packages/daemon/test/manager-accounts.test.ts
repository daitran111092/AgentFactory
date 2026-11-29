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
  earliestReset() { return '2026-09-29T08:00:00.000Z'; }
}

const REJECTED: RateLimitInfo = { status: 'rejected', window: 'five_hour', resetsAt: '2026-09-29T08:00:00.000Z', fiveHour: { used: 1, resetsAt: '2026-09-29T08:00:00.000Z' }, week: null };
const OK: RateLimitInfo = { status: 'allowed', window: 'five_hour', resetsAt: null, fiveHour: { used: 0.3, resetsAt: '2026-09-29T08:00:00.000Z' }, week: null };

let repo: Repo, bus: EventBus, runner: FakeRunner, mgr: SessionManager, acc: FakeAccounts, events: AppEvent[], projectId: string;
beforeEach(() => {
  repo = new Repo(openDb(':memory:')); bus = new EventBus(repo); runner = new FakeRunner(); acc = new FakeAccounts();
  mgr = new SessionManager({ repo, bus, runner, accounts: acc });
  events = []; bus.subscribe((e) => events.push(e));
  projectId = repo.upsertProject('/work/app').id;
});
const settle = async () => { for (let i = 0; i < 10; i++) await tick(); };
const hitLimit = (h = runner.last, sid?: string) => {
  h.q.push({ kind: 'rateLimit', info: REJECTED });
  h.emit({ t: 'turn.finished', sessionId: sid ?? '', usage: { input: 0, output: 0, cacheRead: 0 }, costUsd: 0, durationMs: 1, isError: true });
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
    expect(repo.getSession(s.id)!.lastError).toMatch(/acc-A hết limit/);
  });

  it('when every account is limited: error, no relaunch', async () => {
    acc.limited = new Set(['B', 'C']);
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    hitLimit(runner.last, s.id);
    await settle();
    expect(runner.starts).toHaveLength(1);
    expect(repo.getSession(s.id)!.lastError).toMatch(/Tất cả account đã hết limit/);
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
    h.emit({ t: 'turn.finished', sessionId: s.id, usage: { input: 0, output: 0, cacheRead: 0 }, costUsd: 0, durationMs: 1, isError: false });
    await settle();
    expect(acc.limited.has('A')).toBe(true);
    expect(acc.activeId).toBe('A');
    expect(runner.starts).toHaveLength(1);
    expect(events.some((e) => e.t === 'account.switched')).toBe(false);
    expect(events.some((e) => e.t === 'message.user' && e.text === CONTINUE_TEXT)).toBe(false);
    expect(repo.getSession(s.id)).toMatchObject({ state: 'idle', accountId: 'A' });
    // The armed rejection was consumed: a later error turn / exit on the same process does not switch either.
    h.emit({ t: 'turn.finished', sessionId: s.id, usage: { input: 0, output: 0, cacheRead: 0 }, costUsd: 0, durationMs: 1, isError: true });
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
