import { describe, it, expect } from 'vitest';
import {
  MAX_AGENT_FILES, STAGE_ORDER, agentKey, applyAgentEvent, mainStatusOf, projectIdOfSlice,
  type AgentMap, type AppEvent, type AppEventBody, type SessionDTO,
} from '@af/shared';

let seq = 0;
const ev = (body: AppEventBody): AppEvent => ({ ...body, seq: ++seq, at: `t${seq}` }) as AppEvent;
const run = (...bodies: AppEventBody[]): AgentMap => bodies.reduce<AgentMap>((m, b) => applyAgentEvent(m, ev(b)), {});
const session = (over: Partial<SessionDTO> = {}): SessionDTO => ({
  id: 's1', projectId: 'P', sliceId: null, cwd: '/p', claudeSessionId: null, runner: 'cli', state: 'running',
  title: 'Fix login', tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false, createdAt: 'x', updatedAt: 'x', ...over,
});
const MAIN = agentKey('s1', 'main');
const SUB = agentKey('s1', 'sub:t1');
const spawn: AppEventBody = { t: 'agent.spawned', sessionId: 's1', agentRef: 'sub:t1', parentRef: 'main', kind: 'Explore', description: 'Find usages' };

describe('mainStatusOf', () => {
  it('maps session state to main agent status', () => {
    expect(mainStatusOf('running')).toBe('running');
    expect(mainStatusOf('waiting')).toBe('running');
    expect(mainStatusOf('error')).toBe('error');
    for (const s of ['new', 'idle', 'suspended'] as const) expect(mainStatusOf(s)).toBe('idle');
  });
});

describe('applyAgentEvent', () => {
  it('session.created makes the main agent with the session title', () => {
    const m = run({ t: 'session.created', session: session({ state: 'new' }) });
    expect(m[MAIN]).toMatchObject({ sessionId: 's1', ref: 'main', parentRef: null, kind: 'main', description: 'Fix login', status: 'idle' });
  });

  it('agent.spawned → running subagent; agent.finished → finished', () => {
    let m = run({ t: 'session.created', session: session() }, spawn);
    expect(m[SUB]).toMatchObject({ parentRef: 'main', kind: 'Explore', description: 'Find usages', status: 'running' });
    m = applyAgentEvent(m, ev({ t: 'agent.finished', sessionId: 's1', agentRef: 'sub:t1' }));
    expect(m[SUB].status).toBe('finished');
  });

  it('a finished subagent stays finished on a stray tool.called; a re-spawn of the same ref runs it again with its history', () => {
    const fin: AppEventBody = { t: 'agent.finished', sessionId: 's1', agentRef: 'sub:t1' };
    const called: AppEventBody = { t: 'tool.called', sessionId: 's1', agentRef: 'sub:t1', toolUseId: 'x1', name: 'Edit', input: {} };
    let m = run({ t: 'session.created', session: session() }, spawn, { t: 'files.touched', sessionId: 's1', agentRef: 'sub:t1', paths: ['/p/a.ts'] }, fin, called);
    expect(m[SUB]).toMatchObject({ status: 'finished', lastTool: { toolUseId: 'x1' } });
    m = applyAgentEvent(m, ev(spawn));
    expect(m[SUB]).toMatchObject({ status: 'running', description: 'Find usages', files: ['/p/a.ts'], lastTool: { toolUseId: 'x1' } });
    m = applyAgentEvent(m, ev(fin));
    expect(m[SUB].status).toBe('finished');
  });

  it('session going idle keeps running subagents running (background work continues)', () => {
    const m = run({ t: 'session.created', session: session() }, spawn, { t: 'session.updated', session: session({ state: 'idle' }) });
    expect(m[MAIN].status).toBe('idle');
    expect(m[SUB].status).toBe('running');
  });

  it('session suspended finishes subagents that are still running (CLI gone)', () => {
    const m = run({ t: 'session.created', session: session() }, spawn, { t: 'session.updated', session: session({ state: 'suspended' }) });
    expect(m[SUB].status).toBe('finished');
  });

  it('session error finishes subagents that are still running (CLI gone)', () => {
    const m = run({ t: 'session.created', session: session() }, spawn, { t: 'session.updated', session: session({ state: 'error' }) });
    expect(m[SUB].status).toBe('finished');
  });

  it('tool.called sets a pending lastTool; the matching tool.result completes it', () => {
    let m = run({ t: 'tool.called', sessionId: 's1', agentRef: 'main', toolUseId: 'u1', name: 'Edit', input: {} });
    expect(m[MAIN].lastTool).toEqual({ toolUseId: 'u1', name: 'Edit', summary: null, ok: null });
    const same = applyAgentEvent(m, ev({ t: 'tool.result', sessionId: 's1', agentRef: 'main', toolUseId: 'other', ok: true, summary: 'x' }));
    expect(same).toBe(m);
    m = applyAgentEvent(m, ev({ t: 'tool.result', sessionId: 's1', agentRef: 'main', toolUseId: 'u1', ok: false, summary: 'boom' }));
    expect(m[MAIN].lastTool).toEqual({ toolUseId: 'u1', name: 'Edit', summary: 'boom', ok: false });
  });

  it('files.touched keeps newest first, no duplicates, capped', () => {
    let m = run({ t: 'files.touched', sessionId: 's1', agentRef: 'main', paths: ['/a', '/b'] }, { t: 'files.touched', sessionId: 's1', agentRef: 'main', paths: ['/a'] });
    expect(m[MAIN].files).toEqual(['/a', '/b']);
    for (let i = 0; i < 30; i++) m = applyAgentEvent(m, ev({ t: 'files.touched', sessionId: 's1', agentRef: 'main', paths: [`/f${i}`] }));
    expect(m[MAIN].files).toHaveLength(MAX_AGENT_FILES);
    expect(m[MAIN].files[0]).toBe('/f29');
  });

  it('events for an agent never seen create a placeholder instead of being lost', () => {
    const m = run({ t: 'tool.called', sessionId: 's9', agentRef: 'sub:x', toolUseId: 'u', name: 'Grep', input: {} });
    expect(m[agentKey('s9', 'sub:x')]).toMatchObject({ ref: 'sub:x', parentRef: 'main', status: 'running' });
  });

  it('irrelevant or no-op events return the same reference', () => {
    const m = run({ t: 'session.created', session: session() });
    expect(applyAgentEvent(m, ev({ t: 'message.user', sessionId: 's1', text: 'hi', imageCount: 0 }))).toBe(m);
    expect(applyAgentEvent(m, ev({ t: 'session.updated', session: session({ tokensIn: 50 }) }))).toBe(m);
    expect(applyAgentEvent(m, ev({ t: 'agent.finished', sessionId: 's1', agentRef: 'sub:nope' }))).toBe(m);
  });
});

describe('STAGE_ORDER / projectIdOfSlice', () => {
  it('orders the 21 AI-DLC stages', () => {
    expect(STAGE_ORDER).toHaveLength(21);
    expect(STAGE_ORDER.slice(9, 12)).toEqual(['S10', 'S10b', 'S11']);
    expect(STAGE_ORDER.slice(14, 18)).toEqual(['S14', 'S14a', 'S14b', 'S14c']);
    expect(STAGE_ORDER.at(-1)).toBe('S17');
  });
  it('splits the project id off a scoped slice id', () => {
    expect(projectIdOfSlice('abc:SLICE:x')).toBe('abc');
  });
});
