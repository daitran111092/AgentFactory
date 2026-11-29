import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { AgentDTO, AppEvent, RateLimitInfo, SessionDTO } from '@af/shared';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { EventBus } from '../src/events/bus.ts';
import { Broker } from '../src/interactions/broker.ts';
import { INTERRUPTED_BY_RESTART, INTERRUPTED_BY_RESTART_REPORTED, SessionManager } from '../src/sessions/manager.ts';
import { HANDBACK_GRACE_MS } from '../src/sessions/idle.ts';
import { ChildNotifier, formatNotice } from '../src/sessions/child-notifier.ts';
import type { AccountPort } from '../src/accounts/service.ts';
import { FakeRunner, tick, type FakeHandle } from './fake-runner.ts';

class FakeAccounts implements AccountPort {
  activeId = 'A';
  dirs: Record<string, string | null> = { A: null, B: '/acc/B' };
  limited = new Set<string>();
  active() { return { id: this.activeId, configDir: this.dirs[this.activeId] ?? null }; }
  autoSwitch() { return true; }
  label(id: string) { return `acc-${id}`; }
  count() { return Object.keys(this.dirs).length; }
  recordUsage() {}
  markLimited(id: string) { this.limited.add(id); return '2026-11-28T08:00:00.000Z'; }
  pickTarget(from: string) {
    const next = Object.keys(this.dirs).find((id) => id !== from && !this.limited.has(id));
    return next ? { id: next, label: this.label(next) } : null;
  }
  setActive(id: string) { this.activeId = id; }
  vendorOf() { return 'claude' as const; }
  hasUsable() { return true; }
  earliestReset() { return '2026-11-28T08:00:00.000Z'; }
  configDirOf(id: string) { return this.dirs[id] ?? null; }
  markExpired() { return true; }
  clearExpired() { return false; }
  usability(id: string) { return id in this.dirs ? (this.limited.has(id) ? 'limited' as const : 'ok' as const) : null; }
  defaultVendor() { return 'claude' as const; }
  setDefaultVendor() {}
}
const REJECTED: RateLimitInfo = { status: 'rejected', window: 'five_hour', resetsAt: '2026-11-28T08:00:00.000Z', fiveHour: { used: 1, resetsAt: '2026-11-28T08:00:00.000Z' }, week: null };

let accounts: FakeAccounts, repo: Repo, bus: EventBus, runner: FakeRunner, mgr: SessionManager, notifier: ChildNotifier, broker: Broker;
let events: AppEvent[], subs: AgentDTO[], t: number, off: () => void, parentProject: string, childProject: string;
beforeEach(() => {
  t = Date.parse('2026-11-28T08:00:00Z'); subs = [];
  repo = new Repo(openDb(':memory:')); bus = new EventBus(repo); runner = new FakeRunner(); broker = new Broker(repo, bus);
  mgr = new SessionManager({ repo, bus, runner, accounts: (accounts = new FakeAccounts()), agents: { list: () => subs }, now: () => t,
    onMarkedDone: (id) => void notifier.notifyDone(id) });
  notifier = new ChildNotifier({ repo, bus, sessions: mgr, recheckMs: 5 });
  off = notifier.start();
  events = []; bus.subscribe((e) => events.push(e));
  parentProject = repo.upsertProject('/work/web').id;
  childProject = repo.upsertProject('/work/kdrive').id;
});
afterEach(() => off());

const settle = async () => { for (let i = 0; i < 10; i++) await tick(); };
const handleOf = (sid: string): FakeHandle => runner.starts.filter((s) => s.opts.sessionId === sid).at(-1)!.h;
const finish = (sid: string, isError = false) => handleOf(sid).emit({ t: 'turn.finished', sessionId: sid,
  usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, durationMs: 1, isError });
const say = (sid: string, text: string) => handleOf(sid).emit({ t: 'message.assistant', sessionId: sid, agentRef: 'main', text });
/** Notices delivered to `parentId` (through sessions.send, so they show up as its user messages). */
const notices = (parentId: string) => events.filter((e): e is Extract<AppEvent, { t: 'message.user' }> =>
  e.t === 'message.user' && e.sessionId === parentId && e.text.startsWith('[Agent Factory]')).map((e) => e.text);

async function family(opts: { following?: boolean } = {}) {
  const parent = mgr.create({ projectId: parentProject, prompt: { text: 'parent work' } });
  finish(parent.id);
  await settle();
  const child = mgr.create({ projectId: childProject, prompt: { text: 'child work' }, title: 'Fix KDrive',
    parentId: parent.id, following: opts.following ?? true });
  return { parent: parent.id, child: child.id };
}

describe('ChildNotifier', () => {
  it('reports finished once per settle', async () => {
    const { parent, child } = await family();
    say(child, 'All fixed.');
    finish(child);
    await settle();
    finish(child); // a second result in the same settle
    handleOf(child).emit({ t: 'agent.finished', sessionId: child, agentRef: 'main' });
    await settle();
    expect(notices(parent)).toEqual([`[Agent Factory] Child session "Fix KDrive" (kdrive, id ${child}) finished.\n\nAll fixed.`]);
  });

  it('reports again after user message and new settle', async () => {
    const { parent, child } = await family();
    say(child, 'one'); finish(child);
    await settle();
    await mgr.send(child, { text: 'also this' }); // the user typed into the child
    await settle();
    expect(notices(parent)).toHaveLength(1);
    say(child, 'two'); finish(child);
    await settle();
    expect(notices(parent)).toHaveLength(2);
    expect(notices(parent)[1]).toMatch(/finished\.\n\ntwo$/);
  });

  it('waits for background subagent', async () => {
    const { parent, child } = await family();
    const sub = (status: AgentDTO['status'], at: number): AgentDTO => ({ sessionId: child, ref: 'sub:tu1', parentRef: 'main',
      kind: 'implementer', description: 'x', status, lastTool: null, files: [], updatedAt: new Date(at).toISOString() });
    subs = [sub('running', t)];
    finish(child);
    await settle();
    expect(repo.getSession(child)!.state).toBe('idle');
    expect(notices(parent)).toEqual([]);
    // Handed back just now: still within the grace window, so still busy.
    subs = [sub('finished', t)];
    handleOf(child).emit({ t: 'agent.finished', sessionId: child, agentRef: 'sub:tu1' });
    await settle();
    expect(notices(parent)).toEqual([]);
    // The grace window passes with no event: the recheck timer reports it.
    t += HANDBACK_GRACE_MS + 1;
    await new Promise((r) => setTimeout(r, 30));
    await settle();
    expect(notices(parent)).toHaveLength(1);
  });

  it('waits for pending question; silent while waiting', async () => {
    const { parent, child } = await family();
    mgr.setWaiting(child, true);
    await settle();
    expect(repo.getSession(child)!.state).toBe('waiting');
    expect(notices(parent)).toEqual([]);
    mgr.setWaiting(child, false);
    // A pending interaction with the turn already over (e.g. a card nobody answered yet) keeps it busy.
    const { interaction } = broker.request({ projectId: childProject, sessionId: child, agentRef: 'main',
      payload: { kind: 'permission', toolName: 'Bash', input: { command: 'ls' }, toolUseId: 't1' } });
    say(child, 'answer'); finish(child);
    await settle();
    expect(repo.getSession(child)!.state).toBe('idle');
    expect(notices(parent)).toEqual([]);
    broker.answer(interaction.id, { kind: 'permission', decision: 'allow' });
    await settle();
    expect(notices(parent)).toHaveLength(1);
  });

  it('failed on error state', async () => {
    const { parent, child } = await family();
    handleOf(child).exit(1, ['boom: crashed']);
    await settle();
    expect(repo.getSession(child)!.state).toBe('error');
    expect(notices(parent)).toEqual([`[Agent Factory] Child session "Fix KDrive" (kdrive, id ${child}) failed.\n\nboom: crashed`]);
    // An auth-failed turn on the relaunched child is a failure too (text: the last answer, no lastError).
    await mgr.send(child, { text: 'retry' });
    handleOf(child).emit({ t: 'session.authFailed', sessionId: child });
    say(child, 'Invalid API key · Please run /login');
    finish(child, true);
    await settle();
    expect(notices(parent)).toHaveLength(2);
    expect(notices(parent)[1]).toMatch(/\) failed\.\n\nInvalid API key/);
  });

  it('silent on user interrupt', async () => {
    const { parent, child } = await family();
    await mgr.interrupt(child);
    finish(child, true);
    await settle();
    expect(repo.getSession(child)!.state).toBe('idle');
    expect(notices(parent)).toEqual([]);
    await mgr.send(child, { text: 'go on' });
    finish(child);
    await settle();
    expect(notices(parent)).toHaveLength(1);
  });

  it('silent on limit auto-switch', async () => {
    const { parent, child } = await family();
    const first = handleOf(child);
    first.q.push({ kind: 'rateLimit', info: REJECTED });
    finish(child, true);
    await settle();
    expect(handleOf(child)).not.toBe(first); // relaunched on the other account
    expect(repo.getSession(child)!.state).toBe('running');
    expect(notices(parent)).toEqual([]);
    say(child, 'resumed and done'); finish(child);
    await settle();
    expect(notices(parent)).toHaveLength(1);
    expect(notices(parent)[0]).toMatch(/finished\.\n\nresumed and done$/);
  });

  it('silent on limit auto-switch when the limited process exits non-zero', async () => {
    const { parent, child } = await family();
    const first = handleOf(child);
    first.q.push({ kind: 'rateLimit', info: REJECTED });
    first.exit(1, ['rate limited']);
    await settle();
    expect(handleOf(child)).not.toBe(first); // relaunched on the other account
    expect(notices(parent)).toEqual([]);
    await new Promise((r) => setTimeout(r, 30)); // any recheck timer has fired by now
    await settle();
    expect(notices(parent)).toEqual([]);
    say(child, 'resumed and done'); finish(child);
    await settle();
    expect(notices(parent)).toEqual([`[Agent Factory] Child session "Fix KDrive" (kdrive, id ${child}) finished.\n\nresumed and done`]);
  });

  it('failed once when every account is limited (exit non-zero)', async () => {
    const { parent, child } = await family();
    accounts.limited.add('B');
    const first = handleOf(child);
    first.q.push({ kind: 'rateLimit', info: REJECTED });
    first.exit(1, ['rate limited']);
    await settle();
    await new Promise((r) => setTimeout(r, 30));
    await settle();
    expect(handleOf(child)).toBe(first); // not relaunched
    expect(repo.getSession(child)!.state).toBe('error');
    expect(notices(parent)).toHaveLength(1);
    expect(notices(parent)[0]).toMatch(/\) failed\.\n\nAll accounts have hit their limit/);
  });

  it('marked done notifies even after finished', async () => {
    const { parent, child } = await family();
    say(child, 'final'); finish(child);
    await settle();
    await mgr.markDone(child);
    await settle();
    expect(notices(parent)).toEqual([
      `[Agent Factory] Child session "Fix KDrive" (kdrive, id ${child}) finished.\n\nfinal`,
      `[Agent Factory] Child session "Fix KDrive" (kdrive, id ${child}) marked done.\n\nfinal`,
    ]);
  });

  it('no notice when unfollowed', async () => {
    const { parent, child } = await family({ following: false });
    finish(child);
    await settle();
    await mgr.markDone(child);
    await settle();
    expect(notices(parent)).toEqual([]);
  });

  it('no notice when parent done', async () => {
    const { parent, child } = await family();
    await mgr.markDone(parent);
    finish(child);
    await settle();
    expect(notices(parent)).toEqual([]);
    expect(runner.starts.filter((s) => s.opts.sessionId === parent)).toHaveLength(1);
  });

  it('parent running receives send', async () => {
    const { parent, child } = await family();
    await mgr.send(parent, { text: 'keep going' });
    expect(repo.getSession(parent)!.state).toBe('running');
    finish(child);
    await settle();
    expect(runner.starts.filter((s) => s.opts.sessionId === parent)).toHaveLength(1);
    expect(handleOf(parent).sent.at(-1)!.text).toMatch(/^\[Agent Factory\] Child session "Fix KDrive"/);
  });

  it('parent suspended relaunched', async () => {
    const { parent, child } = await family();
    await mgr.close(parent);
    expect(repo.getSession(parent)!.state).toBe('suspended');
    finish(child);
    await settle();
    const starts = runner.starts.filter((s) => s.opts.sessionId === parent);
    expect(starts).toHaveLength(2);
    expect(starts[1]!.opts.prompt!.text).toMatch(/^\[Agent Factory\] Child session "Fix KDrive".*finished\./);
    expect(repo.getSession(parent)!.state).toBe('running');
  });

  it('interrupted at startup once', async () => {
    const { parent, child } = await family();
    say(child, 'half way');
    await settle();
    await mgr.shutdown(); // the daemon stops mid-turn: child suspended with INTERRUPTED_BY_RESTART
    expect(repo.getSession(child)).toMatchObject({ state: 'suspended', lastError: INTERRUPTED_BY_RESTART });
    // A fresh daemon on the same database.
    off();
    events = [];
    const mgr2 = new SessionManager({ repo, bus, runner, agents: { list: () => [] } });
    mgr2.boot();
    const n2 = new ChildNotifier({ repo, bus, sessions: mgr2 });
    const off2 = n2.start();
    n2.notifyInterruptedAtStartup();
    n2.notifyInterruptedAtStartup();
    await settle();
    expect(notices(parent)).toEqual([`[Agent Factory] Child session "Fix KDrive" (kdrive, id ${child}) interrupted.\n\nThe child's turn was cut off by a daemon restart; its answer is lost.`]);
    expect(repo.getSession(child)).toMatchObject({ state: 'suspended', lastError: INTERRUPTED_BY_RESTART_REPORTED });
    // A second restart while the child is still suspended: the parent is not told (nor relaunched) again.
    await mgr2.shutdown();
    off2();
    const mgr3 = new SessionManager({ repo, bus, runner, agents: { list: () => [] } });
    mgr3.boot();
    const n3 = new ChildNotifier({ repo, bus, sessions: mgr3 });
    const off3 = n3.start();
    const parentStarts = runner.starts.filter((s) => s.opts.sessionId === parent).length;
    n3.notifyInterruptedAtStartup();
    await settle();
    expect(notices(parent)).toHaveLength(1);
    expect(runner.starts.filter((s) => s.opts.sessionId === parent)).toHaveLength(parentStarts);
    off3();
  });

  const LEGACY_VI = 'Lượt trả lời bị ngắt vì daemon khởi động lại (vd. release:local) — câu trả lời đã mất, hãy gửi lại tin nhắn.';
  const freshNotifier = () => {
    const m = new SessionManager({ repo, bus, runner, agents: { list: () => [] } });
    m.boot();
    const n = new ChildNotifier({ repo, bus, sessions: m });
    return { n, off: n.start() };
  };

  it('legacy Vietnamese interrupt is reported once and rewritten to REPORTED', async () => {
    const { parent, child } = await family();
    say(child, 'half way');
    await settle();
    await mgr.shutdown();
    repo.updateSession(child, { lastError: LEGACY_VI }, { touch: false });
    off();
    events = [];
    const { n, off: off2 } = freshNotifier();
    n.notifyInterruptedAtStartup();
    n.notifyInterruptedAtStartup();
    await settle();
    expect(notices(parent)).toHaveLength(1);
    expect(repo.getSession(child)).toMatchObject({ state: 'suspended', lastError: INTERRUPTED_BY_RESTART_REPORTED });
    off2();
  });

  it('legacy "(đã báo session cha)" form is not reported again', async () => {
    const { parent, child } = await family();
    say(child, 'half way');
    await settle();
    await mgr.shutdown();
    repo.updateSession(child, { lastError: `${LEGACY_VI} (đã báo session cha)` }, { touch: false });
    off();
    events = [];
    const { n, off: off2 } = freshNotifier();
    n.notifyInterruptedAtStartup();
    await settle();
    expect(notices(parent)).toHaveLength(0);
    expect(repo.getSession(child)!.lastError).toBe(`${LEGACY_VI} (đã báo session cha)`);
    off2();
  });

  it('a stale interrupt (no turn in flight) does not silence a later settle', async () => {
    const { parent, child } = await family();
    finish(child);
    await settle();
    expect(notices(parent)).toHaveLength(1);
    await mgr.interrupt(child); // idle: nothing to interrupt
    await mgr.send(child, { text: 'next' });
    finish(child);
    await settle();
    expect(notices(parent)).toHaveLength(2);
  });

  it('failed on a plain error turn (not auth, limit or interrupt)', async () => {
    const { parent, child } = await family();
    say(child, 'API Error: 500 overloaded');
    finish(child, true);
    await settle();
    expect(repo.getSession(child)!.state).toBe('idle');
    expect(notices(parent)).toEqual([`[Agent Factory] Child session "Fix KDrive" (kdrive, id ${child}) failed.\n\nAPI Error: 500 overloaded`]);
  });

  it('a throwing check is logged, never uncaught', async () => {
    const { child } = await family();
    off();
    const boom = { isBusy: () => { throw new Error('boom'); }, send: mgr.send.bind(mgr), lastTurnEnd: () => null, markInterruptReported: () => {} };
    const n = new ChildNotifier({ repo, bus, sessions: boom });
    off = n.start();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    finish(child);
    await settle();
    expect(err).toHaveBeenCalledWith('[child-notifier] check failed', child, expect.any(Error));
    err.mockRestore();
  });

  it('truncates at 1500', async () => {
    const child = { id: 'c1', title: 'T' } as SessionDTO;
    const long = 'x'.repeat(1600);
    expect(formatNotice('finished', child, 'proj', long))
      .toBe(`[Agent Factory] Child session "T" (proj, id c1) finished.\n\n${'x'.repeat(1500)}…truncated, call child_result for the full text`);
    expect(formatNotice('failed', child, 'proj', 'y'.repeat(1500))).toBe(`[Agent Factory] Child session "T" (proj, id c1) failed.\n\n${'y'.repeat(1500)}`);
    const { parent, child: cid } = await family();
    say(cid, long); finish(cid);
    await settle();
    expect(notices(parent)[0]).toMatch(/x{1500}…truncated, call child_result for the full text$/);
  });
});
