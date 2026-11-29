import { describe, it, expect } from 'vitest';
import { agentKey, type AppEvent, type AppEventBody } from '@af/shared';
import { applySnapshot, initialState, reduce } from '../src/state/reduce.ts';
import { agent, project, session, unit } from './helpers/world.ts';

let seq = 0;
const ev = (body: AppEventBody): AppEvent => ({ ...body, seq: ++seq, at: `t${seq}` }) as AppEvent;

describe('reduce / agents + units', () => {
  it('applySnapshot hydrates agents by key, units by project, and marks the state hydrated', () => {
    const s = applySnapshot(initialState, {
      projects: [project()], sessions: [session('s1')], interactions: [], slices: [],
      units: [unit('UNIT-A', 'P:SLICE-main')], agents: [agent('s1', 'main')], lastSeq: 7,
    });
    expect(s.hydrated).toBe(true);
    expect(Object.keys(s.agents)).toEqual([agentKey('s1', 'main')]);
    expect(s.units.P.map((u) => u.title)).toEqual(['UNIT-A']);
  });

  it('applies agent events for sessions whose chat was never opened', () => {
    seq = 0;
    let s = reduce(initialState, ev({ t: 'session.created', session: session('s1', { state: 'running' }) }));
    s = reduce(s, ev({ t: 'agent.spawned', sessionId: 's1', agentRef: 'sub:t1', parentRef: 'main', kind: 'Explore', description: 'Find usages' }));
    expect(s.items.s1).toBeUndefined();
    expect(s.agents[agentKey('s1', 'sub:t1')]).toMatchObject({ status: 'running', description: 'Find usages' });
    expect(s.pending.s1).toHaveLength(1); // M1 buffering for a later chat open is untouched
  });

  it('keeps the agents reference for events that do not touch agents', () => {
    seq = 0;
    const s1 = reduce(initialState, ev({ t: 'session.created', session: session('s1') }));
    const s2 = reduce(s1, ev({ t: 'message.user', sessionId: 's1', text: 'hi', imageCount: 0 }));
    expect(s2.agents).toBe(s1.agents);
  });

  it('units.updated replaces the units of that project only', () => {
    seq = 0;
    let s = reduce(initialState, ev({ t: 'units.updated', projectId: 'P', units: [unit('UNIT-A', 'P:S')] }));
    s = reduce(s, ev({ t: 'units.updated', projectId: 'Q', units: [unit('UNIT-Q', 'Q:S')] }));
    s = reduce(s, ev({ t: 'units.updated', projectId: 'P', units: [] }));
    expect(s.units).toEqual({ P: [], Q: [unit('UNIT-Q', 'Q:S')] });
  });
});
