import { describe, it, expect, beforeEach, vi } from 'vitest';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { EventBus } from '../src/events/bus.ts';
import { CLEAR_TIMEOUT_MS, INTERRUPTED_BY_RESTART, SessionManager, titleFrom } from '../src/sessions/manager.ts';
import { FakeRunner, tick } from './fake-runner.ts';
import type { AppEvent } from '@af/shared';

let repo: Repo, bus: EventBus, runner: FakeRunner, mgr: SessionManager, events: AppEvent[], exited: string[], projectId: string;
beforeEach(() => {
  repo = new Repo(openDb(':memory:')); bus = new EventBus(repo); runner = new FakeRunner(); exited = [];
  mgr = new SessionManager({ repo, bus, runner, onExit: (id) => exited.push(id) });
  events = []; bus.subscribe((e) => events.push(e));
  projectId = repo.upsertProject('/work/web').id;
});
const finish = (sid: string, input = 10, output = 5, cost = 0.01) =>
  runner.last.emit({ t: 'turn.finished', sessionId: sid, usage: { input, output, cacheRead: 0, cacheWrite: 0 }, costUsd: cost, durationMs: 1, isError: false });

describe('SessionManager', () => {
  it('creates a session, starts the runner in the project root and tracks the claude id and usage', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'Fix the login bug\nmore details' } });
    expect(s).toMatchObject({ state: 'running', cwd: '/work/web', title: 'Fix the login bug', runner: 'cli' });
    expect(runner.starts[0].opts).toMatchObject({ sessionId: s.id, cwd: '/work/web', resumeId: null });
    expect(events.map((e) => e.t)).toEqual(['session.created', 'message.user', 'session.updated']);
    runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-1' });
    finish(s.id); finish(s.id, 1, 1, 0.005);
    await tick();
    expect(repo.getSession(s.id)).toMatchObject({ claudeSessionId: 'c-1', state: 'idle', tokensIn: 11, tokensOut: 6 });
    expect(repo.getSession(s.id)!.costUsd).toBeCloseTo(0.015);
  });

  it('session.context updates ctxUsed/ctxWindow (only present fields) without publishing, persisting or touching state/needsReview', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'hi' } });
    finish(s.id);
    await tick();
    repo.updateSession(s.id, { needsReview: false }); // user looked at it
    runner.last.emit({ t: 'session.context', sessionId: s.id, used: 100, window: 200000 });
    await tick();
    expect(repo.getSession(s.id)).toMatchObject({ ctxUsed: 100, ctxWindow: 200000, state: 'idle', needsReview: false });
    runner.last.emit({ t: 'session.context', sessionId: s.id, used: 250 });
    await tick();
    expect(repo.getSession(s.id)).toMatchObject({ ctxUsed: 250, ctxWindow: 200000 });
    runner.last.emit({ t: 'session.context', sessionId: s.id, window: 1000000 });
    await tick();
    expect(repo.getSession(s.id)).toMatchObject({ ctxUsed: 250, ctxWindow: 1000000, state: 'idle', needsReview: false });
    runner.last.emit({ t: 'session.context', sessionId: s.id, used: 300, cached: 280 });
    await tick();
    expect(repo.getSession(s.id)).toMatchObject({ ctxUsed: 300, ctxCached: 280 });
    expect(events.map((e) => e.t)).not.toContain('session.context');
    expect(repo.eventsOfTypes(s.id, ['session.context'])).toEqual([]);
  });

  it('session.compacted is persisted and published, and nulls ctxUsed (window unchanged)', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'hi' } });
    runner.last.emit({ t: 'session.context', sessionId: s.id, used: 150000, window: 200000 });
    await tick();
    runner.last.emit({ t: 'session.compacted', sessionId: s.id });
    await tick();
    expect(events.map((e) => e.t)).toContain('session.compacted');
    expect(repo.eventsOfTypes(s.id, ['session.compacted'])).toHaveLength(1);
    expect(repo.getSession(s.id)).toMatchObject({ ctxUsed: null, ctxWindow: 200000 });
  });

  it('needsReview: set when a turn ends, cleared by a new message, kept while running', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'Fix the login bug' } });
    expect(repo.getSession(s.id)!.needsReview).toBe(false);
    finish(s.id);
    await tick();
    expect(repo.getSession(s.id)).toMatchObject({ state: 'idle', needsReview: true });
    expect(events.filter((e) => e.t === 'session.updated').at(-1)).toMatchObject({ session: { needsReview: true } });
    await mgr.send(s.id, { text: 'and the signup bug' });
    expect(repo.getSession(s.id)).toMatchObject({ state: 'running', needsReview: false });
  });

  it('keeps the live MCP status per session and clears it when the process exits', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    const servers = [{ name: 'jira', status: 'connected' }];
    runner.last.emit({ t: 'session.mcp', sessionId: s.id, servers });
    await tick();
    expect(mgr.mcpStatus()).toEqual({ [s.id]: servers });
    expect(events.at(-1)).toMatchObject({ t: 'session.mcp', sessionId: s.id, servers });
    runner.last.exit(0);
    await tick();
    expect(mgr.mcpStatus()).toEqual({});
    expect(events.filter((e) => e.t === 'session.mcp').at(-1)).toMatchObject({ sessionId: s.id, servers: [] });
  });

  it('does not publish an empty MCP status on exit when the session never reported one', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.exit(0);
    await tick();
    expect(events.some((e) => e.t === 'session.mcp' && e.sessionId === s.id)).toBe(false);
  });

  it('sends to the live process, and resumes when the process is gone', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-7' });
    await mgr.send(s.id, { text: 'b' });
    expect(runner.last.sent.map((i) => i.text)).toEqual(['a', 'b']);
    await mgr.shutdown();
    expect(repo.getSession(s.id)!.state).toBe('suspended');
    await mgr.send(s.id, { text: 'c' });
    expect(runner.starts).toHaveLength(2);
    expect(runner.starts[1].opts.resumeId).toBe('c-7');
    expect(repo.getSession(s.id)!.state).toBe('running');
  });

  it('resumes when the live process dies during send', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-5' });
    runner.last.closed = true;
    const p = mgr.send(s.id, { text: 'b' });
    runner.last.exit(0);
    await p;
    expect(runner.starts).toHaveLength(2);
    expect(runner.starts[1].opts.resumeId).toBe('c-5');
    expect(repo.getSession(s.id)!.state).toBe('running');
  });

  it('close() stops the runner and leaves the session suspended and resumable', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-3' });
    await mgr.close(s.id);
    expect(runner.last.closed).toBe(true);
    expect(mgr.isLive(s.id)).toBe(false);
    expect(repo.getSession(s.id)!.state).toBe('suspended');
    expect(exited).toEqual([s.id]);
    await mgr.close(s.id); // already closed: no-op
    await mgr.send(s.id, { text: 'b' });
    expect(runner.starts).toHaveLength(2);
    expect(runner.starts[1].opts.resumeId).toBe('c-3');
  });

  it('markDone(): stops the process, state done + needsReview off + session.reviewed; next send resumes', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-9' });
    finish(s.id); await tick();
    expect(repo.getSession(s.id)).toMatchObject({ state: 'idle', needsReview: true });
    events = [];
    await mgr.markDone(s.id);
    expect(runner.last.closed).toBe(true);
    expect(mgr.isLive(s.id)).toBe(false);
    expect(exited).toEqual([s.id]); // onExit → pending questions go stale
    expect(repo.getSession(s.id)).toMatchObject({ state: 'done', needsReview: false });
    expect(events.map((e) => e.t)).toContain('session.reviewed');
    await mgr.send(s.id, { text: 'b' });
    expect(runner.starts[1].opts.resumeId).toBe('c-9');
    expect(repo.getSession(s.id)!.state).toBe('running');
  });

  it('markDone(): allowed while waiting / suspended / error, refused (409) while running, 404 when unknown', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    await expect(mgr.markDone(s.id)).rejects.toMatchObject({ status: 409 });
    expect(repo.getSession(s.id)!.state).toBe('running');
    mgr.setWaiting(s.id, true);
    await mgr.markDone(s.id);
    expect(repo.getSession(s.id)).toMatchObject({ state: 'done', needsReview: false });

    const e = mgr.create({ projectId, prompt: { text: 'x' } });
    runner.last.exit(3, ['boom']); await tick();
    await mgr.markDone(e.id);
    expect(repo.getSession(e.id)).toMatchObject({ state: 'done', lastError: 'boom' });

    const p = mgr.create({ projectId, prompt: { text: 'y' } });
    finish(p.id); await tick(); await mgr.close(p.id);
    await mgr.markDone(p.id);
    expect(repo.getSession(p.id)!.state).toBe('done');
    await expect(mgr.markDone('nope')).rejects.toMatchObject({ status: 404 });
  });

  it('markDone(): takes the session out of In Review; In Review survives a new turn', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    finish(s.id); await tick();
    repo.updateSession(s.id, { inReview: true });
    await mgr.send(s.id, { text: 'b' });
    finish(s.id); await tick();
    expect(repo.getSession(s.id)).toMatchObject({ state: 'idle', inReview: true });
    await mgr.markDone(s.id);
    expect(repo.getSession(s.id)).toMatchObject({ state: 'done', inReview: false });
  });

  it('boot leaves done sessions done', () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    repo.updateSession(s.id, { state: 'done' });
    new SessionManager({ repo, bus, runner: new FakeRunner() }).boot();
    expect(repo.getSession(s.id)!.state).toBe('done');
  });

  it('stays waiting while a prompt is pending', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    mgr.setWaiting(s.id, true);
    expect(repo.getSession(s.id)!.state).toBe('waiting');
    finish(s.id); await tick();
    expect(repo.getSession(s.id)!.state).toBe('waiting');
    mgr.setWaiting(s.id, false);
    expect(repo.getSession(s.id)!.state).toBe('running');
  });

  it('marks crashes as error with the stderr tail and notifies onExit', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.exit(3, ['fatal: not logged in']);
    await tick();
    expect(repo.getSession(s.id)).toMatchObject({ state: 'error', lastError: 'fatal: not logged in' });
    expect(exited).toEqual([s.id]);
    expect(mgr.isLive(s.id)).toBe(false);
  });

  it('treats SIGINT exits as suspended', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.exit(null, [], 'SIGINT');
    await tick();
    expect(repo.getSession(s.id)!.state).toBe('suspended');
  });

  it('boot suspends sessions that were live before a restart', () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    const fresh = new SessionManager({ repo, bus, runner: new FakeRunner() });
    fresh.boot();
    expect(repo.getSession(s.id)!.state).toBe('suspended');
  });

  it('shutdown() flags a turn still in progress as interrupted, but not an idle session', async () => {
    const busy = mgr.create({ projectId, prompt: { text: 'a' } });
    const busyH = runner.last;
    const idle = mgr.create({ projectId, prompt: { text: 'b' } });
    finish(idle.id);
    await tick();
    expect(busyH).not.toBe(runner.last);
    await mgr.shutdown();
    expect(repo.getSession(busy.id)).toMatchObject({ state: 'suspended', lastError: INTERRUPTED_BY_RESTART });
    expect(repo.getSession(idle.id)).toMatchObject({ state: 'suspended', lastError: null });
  });

  it('boot flags sessions left running by a daemon that died mid-turn as interrupted', async () => {
    const busy = mgr.create({ projectId, prompt: { text: 'a' } });
    const idle = mgr.create({ projectId, prompt: { text: 'b' } });
    finish(idle.id);
    await tick();
    const fresh = new SessionManager({ repo, bus, runner: new FakeRunner() });
    fresh.boot();
    expect(repo.getSession(busy.id)).toMatchObject({ state: 'suspended', lastError: INTERRUPTED_BY_RESTART });
    expect(repo.getSession(idle.id)).toMatchObject({ state: 'suspended', lastError: null });
  });

  it('a new message clears the interrupted flag', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    await mgr.shutdown();
    await mgr.send(s.id, { text: 'a' });
    expect(repo.getSession(s.id)).toMatchObject({ state: 'running', lastError: null });
  });

  it('boot suspends idle sessions too, since their process no longer exists', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    finish(s.id);
    await tick();
    expect(repo.getSession(s.id)!.state).toBe('idle');
    const fresh = new SessionManager({ repo, bus, runner: new FakeRunner() });
    fresh.boot();
    expect(repo.getSession(s.id)!.state).toBe('suspended');
  });

  it('validates input', async () => {
    expect(() => mgr.create({ projectId: 'nope', prompt: { text: 'a' } })).toThrow(expect.objectContaining({ status: 404 }));
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    await expect(mgr.send(s.id, { text: '   ' })).rejects.toMatchObject({ status: 400 });
    await expect(mgr.send('nope', { text: 'x' })).rejects.toMatchObject({ status: 404 });
    await mgr.shutdown();
    await expect(mgr.interrupt(s.id)).rejects.toMatchObject({ status: 409 });
  });

  it('starts resumed sessions with the given claude id', () => {
    const s = mgr.create({ projectId, prompt: { text: 'continue' }, resumeId: 'old-1', title: 'Old chat' });
    expect(s).toMatchObject({ claudeSessionId: 'old-1', title: 'Old chat' });
    expect(runner.last).toBeDefined();
    expect(runner.starts[0].opts.resumeId).toBe('old-1');
  });

  it('remove(): 404 when unknown, 409 while still live, deletes and publishes session.removed once suspended', async () => {
    await expect(mgr.remove('missing')).rejects.toMatchObject({ status: 404 });

    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    await expect(mgr.remove(s.id)).rejects.toMatchObject({ status: 409 });

    await mgr.close(s.id);
    events.length = 0;
    await mgr.remove(s.id);
    expect(repo.getSession(s.id)).toBeUndefined();
    expect(events.map((e) => e.t)).toContain('session.removed');
    const removed = events.find((e) => e.t === 'session.removed');
    expect(removed).toMatchObject({ sessionId: s.id, projectId });
  });

  it('a turn the CLI starts on its own (session idle) marks it running until turn.finished', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'Fix the login bug' } });
    finish(s.id);
    await tick();
    expect(repo.getSession(s.id)!.state).toBe('idle');
    events.length = 0;
    runner.last.emit({ t: 'tool.called', sessionId: s.id, agentRef: 'main', toolUseId: 'bg1', name: 'Bash', input: { command: 'ls' } });
    await tick();
    expect(repo.getSession(s.id)!.state).toBe('running');
    const i = events.findIndex((e) => e.t === 'session.updated' && e.session.state === 'running');
    const j = events.findIndex((e) => e.t === 'tool.called');
    expect(i).toBeGreaterThanOrEqual(0);
    expect(i).toBeLessThan(j); // running is published before the activity
    finish(s.id);
    await tick();
    expect(repo.getSession(s.id)).toMatchObject({ state: 'idle', needsReview: true });
  });

  it('subagent-only activity after the turn ended keeps the session idle (and still needing review)', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'Fix the login bug' } });
    finish(s.id);
    await tick();
    runner.last.emit({ t: 'tool.called', sessionId: s.id, agentRef: 'sub:bg1', toolUseId: 't2', name: 'Bash', input: { command: 'ls' } });
    runner.last.emit({ t: 'message.assistant', sessionId: s.id, agentRef: 'sub:bg1', text: 'working' });
    await tick();
    expect(repo.getSession(s.id)).toMatchObject({ state: 'idle', needsReview: true });
    expect(events.some((e) => e.t === 'tool.called')).toBe(true);
  });
});

describe('SessionManager · start flags', () => {
  it('create stores mode + effort and starts the runner with them; defaults are default / null', () => {
    const a = mgr.create({ projectId, prompt: { text: 'a' }, permissionMode: 'plan', effort: 'high' });
    expect(a).toMatchObject({ permissionMode: 'plan', effort: 'high' });
    expect(runner.starts[0].opts).toMatchObject({ permissionMode: 'plan', effort: 'high' });
    const b = mgr.create({ projectId, prompt: { text: 'b' } });
    expect(b).toMatchObject({ permissionMode: 'default', effort: null });
    expect(runner.starts[1].opts).toMatchObject({ permissionMode: 'default', effort: null });
  });

  it('create stores the model and starts (and resumes) the runner with it; default null', async () => {
    const a = mgr.create({ projectId, prompt: { text: 'a' }, model: 'claude-opus-5-5' });
    expect(a).toMatchObject({ model: 'claude-opus-5-5' });
    expect(repo.getSession(a.id)).toMatchObject({ model: 'claude-opus-5-5' });
    expect(runner.starts[0].opts).toMatchObject({ model: 'claude-opus-5-5' });
    const b = mgr.create({ projectId, prompt: { text: 'b' } });
    expect(b).toMatchObject({ model: null });
    expect(runner.starts[1].opts).toMatchObject({ model: null });
  });

  it('never passes a mode outside the app list back as a start flag', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-8' });
    await tick();
    repo.updateSession(s.id, { permissionMode: 'bypassPermissions' });
    await mgr.close(s.id);
    await mgr.send(s.id, { text: 'b' });
    expect(runner.starts[1].opts.resumeId).toBe('c-8');
    expect(runner.starts[1].opts.permissionMode).toBeUndefined();
  });
});

describe('SessionManager · updateSettings', () => {
  it('live: sends the control requests and persists each field as its own control resolves (Fix round 1 #1)', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    events.length = 0;
    const r = await mgr.updateSettings(s.id, { permissionMode: 'acceptEdits', effort: 'low' });
    expect(runner.last.controls).toEqual([
      { subtype: 'set_permission_mode', mode: 'acceptEdits' },
      { subtype: 'apply_flag_settings', settings: { effortLevel: 'low' } },
    ]);
    expect(r).toMatchObject({ session: { permissionMode: 'acceptEdits', effort: 'low' }, appliesOnRestart: false });
    expect(repo.getSession(s.id)).toMatchObject({ permissionMode: 'acceptEdits', effort: 'low' });
    // Each field is its own control request and its own persisted write (never one merged write at the
    // end) — see the next test for why that matters.
    expect(events.filter((e) => e.t === 'session.updated')).toHaveLength(2);
  });

  it('a CLI-side mode switch landing while the effort request is still in flight is never overwritten (Fix round 1 #1)', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    // The CLI reports its own status change ('plan') while it is still processing our effort request —
    // simulates e.g. an ExitPlanMode happening concurrently. A final merged write of the originally
    // requested permissionMode ('acceptEdits') must never resurrect it over the CLI's own later report.
    runner.last.emitModeOnEffort = 'plan';
    const r = await mgr.updateSettings(s.id, { permissionMode: 'acceptEdits', effort: 'low' });
    expect(repo.getSession(s.id)).toMatchObject({ permissionMode: 'plan', effort: 'low' });
    expect(r.session).toMatchObject({ permissionMode: 'plan', effort: 'low' });
  });

  it('a status for the same request landing before the direct write is not overwritten (final review Minor 1)', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    // The real CLI always sends control_response then system/status right after a successful
    // set_permission_mode — and can report a *further* change in the same stdout batch. Simulate the
    // queue delivering that newer status before applyLive's own direct write for this same field.
    runner.last.emitModeOnPermission = 'plan';
    const r = await mgr.updateSettings(s.id, { permissionMode: 'acceptEdits' });
    expect(repo.getSession(s.id)!.permissionMode).toBe('plan');
    expect(r.session.permissionMode).toBe('plan');
  });

  it('live: a rejected control request is a 502 and nothing is stored', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.controlMode = 'error';
    events.length = 0;
    await expect(mgr.updateSettings(s.id, { permissionMode: 'plan' })).rejects.toMatchObject({ status: 502 });
    expect(repo.getSession(s.id)!.permissionMode).toBe('default');
    expect(events.filter((e) => e.t === 'session.updated')).toHaveLength(0);
  });

  it('Ruling R2: a permissionMode success followed by an effort failure persists the mode, then 502', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.controlMode = 'errorEffort';
    events.length = 0;
    await expect(mgr.updateSettings(s.id, { permissionMode: 'acceptEdits', effort: 'low' })).rejects.toMatchObject({ status: 502 });
    expect(runner.last.controls).toEqual([
      { subtype: 'set_permission_mode', mode: 'acceptEdits' },
      { subtype: 'apply_flag_settings', settings: { effortLevel: 'low' } },
    ]);
    // The DB must not disagree with the live CLI (progress.md Ruling R2): the mode that took
    // effect is persisted and published even though the overall call still surfaces as a 502.
    expect(repo.getSession(s.id)).toMatchObject({ permissionMode: 'acceptEdits', effort: null });
    expect(events.filter((e) => e.t === 'session.updated')).toHaveLength(1);
  });

  it('live: effort null is stored for the next start without a control request (appliesOnRestart)', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' }, effort: 'high' });
    const r = await mgr.updateSettings(s.id, { effort: null });
    expect(runner.last.controls).toEqual([]);
    expect(r).toMatchObject({ session: { effort: null }, appliesOnRestart: true });
  });

  it('a settings change racing the process exit is stored for the next start, never hangs (Review Focus 2)', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-2' });
    runner.last.controlMode = 'gone'; // the process exits while the request is in flight
    const r = await mgr.updateSettings(s.id, { permissionMode: 'plan', effort: 'max' });
    expect(r).toMatchObject({ session: { permissionMode: 'plan', effort: 'max', state: 'suspended' }, appliesOnRestart: false });
    expect(mgr.isLive(s.id)).toBe(false);
    await mgr.send(s.id, { text: 'b' });
    expect(runner.starts[1].opts).toMatchObject({ resumeId: 'c-2', permissionMode: 'plan', effort: 'max' });
  });

  it('retries once on a handle that was relaunched while the exit was being processed (Fix round 1 #7)', async () => {
    // A concurrent activity (e.g. another request calling send()) can relaunch the session in the same
    // window updateSettings is waiting for the dead process's exit to finish being processed. Wire this
    // instance's onExit to simulate exactly that race deterministically: onExit() deletes the dead handle
    // from `live` before invoking the callback, so send() sees no live handle and relaunches synchronously,
    // all before manager's own `await this.pumps.get(id)` resumes.
    let resumed = false;
    let sessionId = '';
    const localRunner = new FakeRunner();
    let localMgr!: SessionManager;
    localMgr = new SessionManager({
      repo, bus, runner: localRunner,
      onExit: () => { if (!resumed) { resumed = true; localMgr.send(sessionId, { text: 'auto-resume' }).catch(() => {}); } },
    });
    const s = localMgr.create({ projectId, prompt: { text: 'a' } });
    sessionId = s.id;
    localRunner.last.controlMode = 'gone'; // the first attempt's process dies mid-request
    const r = await localMgr.updateSettings(s.id, { permissionMode: 'plan' });
    expect(localRunner.starts).toHaveLength(2); // relaunched once by the onExit hook
    expect(localRunner.starts[1].h.controls).toEqual([{ subtype: 'set_permission_mode', mode: 'plan' }]); // retried live
    expect(r).toMatchObject({ session: { permissionMode: 'plan' }, appliesOnRestart: false });
    expect(localMgr.isLive(s.id)).toBe(true);
  });

  it('not running: stored right away and the resumed process uses it (Review Focus 5)', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-4' });
    await mgr.close(s.id);
    const r = await mgr.updateSettings(s.id, { permissionMode: 'auto', effort: 'xhigh' });
    expect(runner.starts[0].h.controls).toEqual([]);
    expect(r).toMatchObject({ session: { permissionMode: 'auto', effort: 'xhigh', state: 'suspended' }, appliesOnRestart: false });
    await mgr.send(s.id, { text: 'b' });
    expect(runner.starts[1].opts).toMatchObject({ resumeId: 'c-4', permissionMode: 'auto', effort: 'xhigh' });
  });

  it('CLI status permissionMode updates the session and publishes only on change (Review Focus 3)', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    await tick();
    events.length = 0;
    runner.last.emitMode('acceptEdits');
    runner.last.emitMode('acceptEdits');
    await tick();
    expect(repo.getSession(s.id)!.permissionMode).toBe('acceptEdits');
    expect(events.filter((e) => e.t === 'session.updated')).toHaveLength(1);
  });

  it('keeps an unknown CLI mode verbatim for display', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.emitMode('bypassPermissions');
    await tick();
    expect(repo.getSession(s.id)!.permissionMode).toBe('bypassPermissions');
  });

  it('404 for an unknown session, 400 for an empty change', async () => {
    await expect(mgr.updateSettings('nope', { permissionMode: 'plan' })).rejects.toMatchObject({ status: 404 });
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    await expect(mgr.updateSettings(s.id, {})).rejects.toMatchObject({ status: 400 });
  });
});

describe('titleFrom', () => {
  it('uses the first line, max 60 chars', () => {
    expect(titleFrom('  hello\nworld')).toBe('hello');
    expect(titleFrom('x'.repeat(80))).toBe('x'.repeat(59) + '…');
    expect(titleFrom('   ')).toBe('New session');
  });
});

describe('SessionManager.clear', () => {
  it('live idle session: sends /clear to the process, no bubble, stores the new claude id, nulls ctx, no review dot', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-old' });
    finish(s.id);
    await tick();
    repo.updateSession(s.id, { ctxUsed: 5000, ctxWindow: 200000, needsReview: false }); // user looked at it
    events.length = 0;
    const out = await mgr.clear(s.id);
    expect(out.state).toBe('idle');
    expect(runner.last.sent.map((i) => i.text)).toEqual(['a', '/clear']);
    expect(runner.starts).toHaveLength(1);
    expect(events.some((e) => e.t === 'message.user')).toBe(false);
    expect(out).toMatchObject({ claudeSessionId: null, ctxUsed: null, ctxWindow: null }); // forgotten at the stdin write
    // what the CLI does for /clear: conversation_reset, a new system/init, an empty result
    runner.last.emit({ t: 'session.cleared', sessionId: s.id });
    await tick();
    expect(repo.getSession(s.id)!.claudeSessionId).toBeNull();
    runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-new' });
    finish(s.id, 0, 0, 0);
    await tick();
    expect(repo.getSession(s.id)).toMatchObject({ claudeSessionId: 'c-new', ctxUsed: null, ctxWindow: null, state: 'idle', needsReview: false });
    expect(repo.eventsOfTypes(s.id, ['session.cleared'])).toHaveLength(1);
    expect(events.some((e) => e.t === 'message.user')).toBe(false);
  });

  it('live clear: the process dying before conversation_reset never resumes the old conversation', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-old' });
    finish(s.id);
    await tick();
    await mgr.clear(s.id);
    runner.last.exit(0); // no session.cleared
    await tick();
    expect(mgr.isBusy(s.id)).toBe(false); // the exit released the clearing marker
    await mgr.send(s.id, { text: 'b' });
    expect(runner.starts[1].opts).toMatchObject({ resumeId: null });
  });

  it('a send racing the /clear waits for its result: bubble after the divider, no review dot, running', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-old' });
    finish(s.id);
    await tick();
    repo.updateSession(s.id, { needsReview: false });
    await mgr.clear(s.id);
    expect(mgr.isBusy(s.id)).toBe(true);
    await expect(mgr.clear(s.id)).rejects.toMatchObject({ status: 409 });
    events.length = 0;
    const sent = mgr.send(s.id, { text: 'b' });
    await tick();
    expect(events.some((e) => e.t === 'message.user')).toBe(false);
    expect(runner.last.sent.map((i) => i.text)).toEqual(['a', '/clear']);
    runner.last.emit({ t: 'session.cleared', sessionId: s.id });
    runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-new' });
    finish(s.id, 0, 0, 0);
    await sent;
    const order = events.map((e) => e.t).filter((t) => t === 'session.cleared' || t === 'message.user');
    expect(order).toEqual(['session.cleared', 'message.user']);
    expect(runner.last.sent.map((i) => i.text)).toEqual(['a', '/clear', 'b']);
    expect(repo.getSession(s.id)).toMatchObject({ state: 'running', needsReview: false, claudeSessionId: 'c-new' });
    expect(events.some((e) => e.t === 'session.updated' && e.session.needsReview)).toBe(false);
  });

  it('a /clear that never reports a result stops holding the session after the timeout', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    finish(s.id);
    await tick();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await mgr.clear(s.id);
      expect(mgr.isBusy(s.id)).toBe(true);
      vi.advanceTimersByTime(CLEAR_TIMEOUT_MS);
      expect(mgr.isBusy(s.id)).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('suspended session: forgets the claude id, publishes session.cleared, next send starts fresh', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-old' });
    finish(s.id);
    await tick();
    await mgr.suspend(s.id);
    repo.updateSession(s.id, { ctxUsed: 5000, ctxWindow: 200000 });
    const out = await mgr.clear(s.id);
    expect(out).toMatchObject({ state: 'suspended', claudeSessionId: null, ctxUsed: null, ctxWindow: null });
    expect(repo.eventsOfTypes(s.id, ['session.cleared'])).toHaveLength(1);
    expect(runner.starts).toHaveLength(1); // no process started for the clear itself
    await mgr.send(s.id, { text: 'b' });
    expect(runner.starts[1].opts).toMatchObject({ resumeId: null });
  });

  it('refuses while running / busy (409) and 404 for an unknown session', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    await expect(mgr.clear(s.id)).rejects.toMatchObject({ status: 409, message: 'Running — wait until it finishes, then /clear' });
    finish(s.id);
    await tick();
    const busy = vi.spyOn(mgr, 'isBusy').mockReturnValue(true); // e.g. a background subagent
    await expect(mgr.clear(s.id)).rejects.toMatchObject({ status: 409 });
    busy.mockRestore();
    expect(runner.last.sent.map((i) => i.text)).toEqual(['a']);
    await expect(mgr.clear('nope')).rejects.toMatchObject({ status: 404 });
  });
});

describe('SessionManager · housekeeping writes (final review)', () => {
  let clock: number;
  beforeEach(() => {
    clock = Date.parse('2026-11-17T08:00:00Z');
    repo = new Repo(openDb(':memory:'), () => new Date(clock).toISOString()); bus = new EventBus(repo); runner = new FakeRunner();
    mgr = new SessionManager({ repo, bus, runner });
    events = []; bus.subscribe((e) => events.push(e));
    projectId = repo.upsertProject('/work/web').id;
  });

  it('session.context keeps updatedAt, and an unchanged value publishes nothing', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'hi' } });
    finish(s.id);
    await tick();
    const before = repo.getSession(s.id)!.updatedAt;
    clock += 60_000;
    runner.last.emit({ t: 'session.context', sessionId: s.id, used: 100, window: 200000 });
    await tick();
    expect(repo.getSession(s.id)).toMatchObject({ ctxUsed: 100, ctxWindow: 200000, updatedAt: before });
    events.length = 0;
    runner.last.emit({ t: 'session.context', sessionId: s.id, used: 100, window: 200000 });
    runner.last.emit({ t: 'session.context', sessionId: s.id, used: 100 });
    await tick();
    expect(events.filter((e) => e.t === 'session.updated')).toHaveLength(0);
  });

  it('clear: a new claude id reported while /clear is still being written is kept', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-old' });
    finish(s.id);
    await tick();
    const h = runner.last;
    h.send = async (i) => {
      h.sent.push(i);
      h.emit({ t: 'session.cleared', sessionId: s.id });
      h.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'c-new' });
      await tick();
    };
    await mgr.clear(s.id);
    expect(repo.getSession(s.id)!.claudeSessionId).toBe('c-new');
  });

  it('clear: the process exiting before conversation_reset still draws the divider (once)', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    finish(s.id);
    await tick();
    await mgr.clear(s.id);
    runner.last.exit(0);
    await tick();
    expect(events.filter((e) => e.t === 'session.cleared')).toHaveLength(1);
  });

  it('clear: the 30 s timeout without conversation_reset still draws the divider (once)', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    finish(s.id);
    await tick();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await mgr.clear(s.id);
      vi.advanceTimersByTime(CLEAR_TIMEOUT_MS);
    } finally { vi.useRealTimers(); }
    expect(events.filter((e) => e.t === 'session.cleared')).toHaveLength(1);
    runner.last.exit(0);
    await tick();
    expect(events.filter((e) => e.t === 'session.cleared')).toHaveLength(1);
  });
});
