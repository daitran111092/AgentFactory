import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { AgentDTO, AppEvent, Interaction, RateLimitInfo } from '@af/shared';
import type { AccountPort } from '../src/accounts/service.ts';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { EventBus } from '../src/events/bus.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { HANDBACK_GRACE_MS, IdleSweeper, isBusy } from '../src/sessions/idle.ts';
import { FakeRunner, tick } from './fake-runner.ts';

const MIN = 60_000;
let repo: Repo, bus: EventBus, runner: FakeRunner, mgr: SessionManager, sweeper: IdleSweeper, projectId: string;
let t: number, subs: AgentDTO[];
beforeEach(() => {
  t = Date.parse('2026-11-17T08:00:00Z'); subs = [];
  repo = new Repo(openDb(':memory:'), () => new Date(t).toISOString()); bus = new EventBus(repo); runner = new FakeRunner();
  const agents = { list: () => subs };
  mgr = new SessionManager({ repo, bus, runner, agents, now: () => t });
  sweeper = new IdleSweeper({ sessions: mgr, repo, now: () => t });
  projectId = repo.upsertProject('/work/web').id;
});
const finish = (sid: string) =>
  runner.last.emit({ t: 'turn.finished', sessionId: sid, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, durationMs: 1, isError: false });
/** A live session whose turn ended at `t`. */
async function idleSession() {
  const s = mgr.create({ projectId, prompt: { text: 'hi' } });
  runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-1' });
  finish(s.id);
  await tick();
  expect(repo.getSession(s.id)!.state).toBe('idle');
  return s.id;
}
const sub = (sessionId: string, status: AgentDTO['status'], updatedAt: number): AgentDTO => ({
  sessionId, ref: 'sub:tu1', parentRef: 'main', kind: 'implementer', description: 'x', status, lastTool: null, files: [],
  updatedAt: new Date(updatedAt).toISOString(),
});

describe('IdleSweeper', () => {
  it('suspends a session idle 61 min: process stopped, needsReview unchanged (true), no lastError', async () => {
    const id = await idleSession();
    expect(repo.getSession(id)!.needsReview).toBe(true);
    const h = runner.last;
    t += 61 * MIN;
    expect(await sweeper.sweep()).toEqual([id]);
    expect(h.closed).toBe(true);
    expect(mgr.isLive(id)).toBe(false);
    expect(mgr.lastActivity(id)).toBeNull();
    expect(repo.getSession(id)).toMatchObject({ state: 'suspended', needsReview: true, lastError: null });
  });

  it('suspend keeps updatedAt: an idle sweep never reorders the sidebar', async () => {
    const id = await idleSession();
    const before = repo.getSession(id)!.updatedAt;
    t += 61 * MIN;
    expect(await sweeper.sweep()).toEqual([id]);
    expect(repo.getSession(id)).toMatchObject({ state: 'suspended', updatedAt: before });
  });

  it('sweep asks SessionManager.isBusy (covers /clear and account switches in flight)', async () => {
    const id = await idleSession();
    t += 61 * MIN;
    const busy = vi.spyOn(mgr, 'isBusy').mockReturnValue(true);
    expect(await sweeper.sweep()).toEqual([]);
    expect(busy).toHaveBeenCalledWith(id);
    busy.mockRestore();
    expect(await sweeper.sweep()).toEqual([id]);
  });

  it('suspend leaves needsReview false as it was', async () => {
    const id = await idleSession();
    repo.updateSession(id, { needsReview: false });
    t += 61 * MIN;
    expect(await sweeper.sweep()).toEqual([id]);
    expect(repo.getSession(id)).toMatchObject({ state: 'suspended', needsReview: false, lastError: null });
  });

  it('leaves a session idle 59 min alone', async () => {
    const id = await idleSession();
    t += 59 * MIN;
    expect(await sweeper.sweep()).toEqual([]);
    expect(mgr.isLive(id)).toBe(true);
    expect(repo.getSession(id)!.state).toBe('idle');
  });

  it('never suspends running or waiting sessions', async () => {
    const a = mgr.create({ projectId, prompt: { text: 'a' } });
    const b = mgr.create({ projectId, prompt: { text: 'b' } });
    mgr.setWaiting(b.id, true);
    t += 120 * MIN;
    expect(await sweeper.sweep()).toEqual([]);
    expect(repo.getSession(a.id)!.state).toBe('running');
    expect(repo.getSession(b.id)!.state).toBe('waiting');
    expect(mgr.isLive(a.id) && mgr.isLive(b.id)).toBe(true);
  });

  it('never suspends a session with a pending interaction', async () => {
    const id = await idleSession();
    const i: Interaction = { id: 'i1', projectId, sessionId: id, sliceId: null, agentRef: 'main', kind: 'permission',
      payload: { kind: 'permission', toolName: 'Bash', input: { command: 'ls' }, toolUseId: 't1' },
      status: 'pending', answer: null, createdAt: 'x', answeredAt: null };
    repo.insertInteraction(i);
    t += 61 * MIN;
    expect(await sweeper.sweep()).toEqual([]);
    expect(mgr.isLive(id)).toBe(true);
  });

  it('keeps an idle main whose subagent finished 60 s ago (handback grace)', async () => {
    const id = await idleSession();
    t += 61 * MIN;
    subs = [sub(id, 'finished', t - 60_000)];
    expect(await sweeper.sweep()).toEqual([]);
    expect(mgr.isLive(id)).toBe(true);
  });

  it('keeps an idle main whose subagent still runs', async () => {
    const id = await idleSession();
    subs = [sub(id, 'running', t)];
    t += 61 * MIN;
    expect(await sweeper.sweep()).toEqual([]);
  });

  it('suspends once the subagent finished 3 min ago', async () => {
    const id = await idleSession();
    t += 61 * MIN;
    subs = [sub(id, 'finished', t - 3 * MIN)];
    expect(await sweeper.sweep()).toEqual([id]);
  });

  it('a runner event 10 min ago resets the clock', async () => {
    const id = await idleSession();
    t += 51 * MIN;
    runner.last.emit({ t: 'tool.result', sessionId: id, agentRef: 'sub:tu1', toolUseId: 'u9', ok: true, output: '' } as never);
    await tick();
    expect(mgr.lastActivity(id)).toBe(t);
    t += 10 * MIN;
    expect(await sweeper.sweep()).toEqual([]);
    t += 50 * MIN;
    expect(await sweeper.sweep()).toEqual([id]);
  });

  it('a dropped session.context event still refreshes lastActivity', async () => {
    const id = await idleSession();
    t += 30 * MIN;
    runner.last.emit({ t: 'session.context', sessionId: id, used: 1, window: 200000 });
    await tick();
    expect(mgr.lastActivity(id)).toBe(t);
  });

  it('a user send refreshes lastActivity', async () => {
    const id = await idleSession();
    t += 30 * MIN;
    await mgr.send(id, { text: 'again' });
    expect(mgr.lastActivity(id)).toBe(t);
  });

  it('after suspend, send() relaunches with --resume of the stored claude id', async () => {
    const id = await idleSession();
    t += 61 * MIN;
    await sweeper.sweep();
    await mgr.send(id, { text: 'back' });
    expect(runner.starts).toHaveLength(2);
    expect(runner.starts[1].opts).toMatchObject({ sessionId: id, resumeId: 'c-1', prompt: { text: 'back' } });
    expect(repo.getSession(id)!.state).toBe('running');
  });

  it('a send racing the sweep wins: the relaunched session stays running and live', async () => {
    const id = await idleSession();
    t += 61 * MIN;
    const sweeping = sweeper.sweep(); // not awaited: the stop is in flight
    const sending = mgr.send(id, { text: 'still here' });
    await Promise.all([sweeping, sending]);
    await tick();
    expect(runner.starts).toHaveLength(2);
    expect(mgr.isLive(id)).toBe(true);
    expect(repo.getSession(id)).toMatchObject({ state: 'running', needsReview: false });
  });

  it('a pending rate-limit rejection does not wake a suspended session (no switch, no relaunch)', async () => {
    const REJECTED: RateLimitInfo = { status: 'rejected', window: 'five_hour', resetsAt: '2026-11-17T12:00:00.000Z', fiveHour: { used: 1, resetsAt: '2026-11-17T12:00:00.000Z' }, week: null };
    const limited: string[] = [];
    const acc: AccountPort = {
      active: () => ({ id: 'A', configDir: null }), autoSwitch: () => true, label: (x) => `acc-${x}`, count: () => 2,
      recordUsage: () => {}, markLimited: (x) => { limited.push(x); return '2026-11-17T12:00:00.000Z'; },
      pickTarget: () => ({ id: 'B', label: 'acc-B' }), setActive: () => {}, earliestReset: () => null, vendorOf: () => 'claude' as const, hasUsable: () => true,
      configDirOf: () => null, usability: () => 'ok', markExpired: () => false, clearExpired: () => false,
      defaultVendor: () => 'claude' as const, setDefaultVendor: () => {},
    } as AccountPort;
    mgr = new SessionManager({ repo, bus, runner, agents: { list: () => subs }, accounts: acc, now: () => t });
    sweeper = new IdleSweeper({ sessions: mgr, repo, now: () => t });
    const events: AppEvent[] = []; bus.subscribe((e) => events.push(e));
    const id = await idleSession();
    runner.last.q.push({ kind: 'rateLimit', info: REJECTED }); // after the last turn: armed, waiting for a turn/exit
    await tick();
    t += 61 * MIN;
    expect(await sweeper.sweep()).toEqual([id]);
    for (let i = 0; i < 10; i++) await tick();
    expect(runner.starts).toHaveLength(1);
    expect(events.map((e) => e.t)).not.toContain('account.switched');
    expect(limited).toEqual(['A']); // the rejection is still recorded
    expect(repo.getSession(id)).toMatchObject({ state: 'suspended', lastError: null });
  });

  it('SessionManager.isBusy follows the same rule', async () => {
    const id = await idleSession();
    expect(mgr.isBusy(id)).toBe(false);
    subs = [sub(id, 'running', t)];
    expect(mgr.isBusy(id)).toBe(true);
  });
});

describe('isBusy', () => {
  const s = (state: string) => ({ id: 's1', state }) as never;
  const now = Date.parse('2026-11-17T08:00:00Z');
  it('mid-turn states are busy', () => {
    for (const st of ['new', 'running', 'waiting']) expect(isBusy(s(st), [], [], now)).toBe(true);
    for (const st of ['idle', 'suspended', 'error']) expect(isBusy(s(st), [], [], now)).toBe(false);
  });
  it('ignores the main agent and other sessions; grace boundary', () => {
    const main = { ...sub('s1', 'running', now), ref: 'main', parentRef: null } as AgentDTO;
    expect(isBusy(s('idle'), [main, sub('s2', 'running', now)], [], now)).toBe(false);
    expect(isBusy(s('idle'), [sub('s1', 'finished', now - HANDBACK_GRACE_MS + 1)], [], now)).toBe(true);
    expect(isBusy(s('idle'), [sub('s1', 'finished', now - HANDBACK_GRACE_MS)], [], now)).toBe(false);
  });
});
