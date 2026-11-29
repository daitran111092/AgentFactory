import { describe, it, expect } from 'vitest';
import type { AppEvent, Slice, ProjectDTO, Interaction } from '@af/shared';
import { initialState, applySnapshot, reduce } from '../src/state/reduce.ts';

const slice = (id: string, projectId: string, over: Partial<Slice> = {}): Slice => ({
  id, localId: id.split(':')[1] ?? id, projectId, title: id,
  lifecycle: 'in-progress', lifecycleRaw: 'in-progress',
  currentStage: 'S3', nextHumanGate: null, components: [], branch: null,
  source: '', hasPendingGate: false, ...over,
});

const project = (over: Partial<ProjectDTO> = {}): ProjectDTO =>
  ({ id: 'P', root: '/p', name: 'p', aidlc: 'v0.8', visible: true, createdAt: '', ...over });

let seq = 0;
const ev = (body: any): AppEvent => ({ ...body, seq: ++seq, at: 'now' });

describe('reduce / slice events', () => {
  it('slice.added inserts into byId and byProject', () => {
    seq = 0;
    const s1 = reduce(initialState, ev({ t: 'slice.added', projectId: 'P', slice: slice('P:A', 'P') }));
    expect(s1.slices.byId['P:A']).toBeTruthy();
    expect(s1.slices.byProject.P).toEqual(['P:A']);
  });

  it('slice.updated replaces existing without duplicating', () => {
    seq = 0;
    let s = reduce(initialState, ev({ t: 'slice.added', projectId: 'P', slice: slice('P:A', 'P') }));
    s = reduce(s, ev({ t: 'slice.updated', projectId: 'P', slice: slice('P:A', 'P', { lifecycle: 'done' }) }));
    expect(s.slices.byProject.P).toEqual(['P:A']);
    expect(s.slices.byId['P:A'].lifecycle).toBe('done');
  });

  it('slice.removed drops from both indexes', () => {
    seq = 0;
    let s = reduce(initialState, ev({ t: 'slice.added', projectId: 'P', slice: slice('P:A', 'P') }));
    s = reduce(s, ev({ t: 'slice.removed', projectId: 'P', sliceId: 'P:A' }));
    expect(s.slices.byId['P:A']).toBeUndefined();
    expect(s.slices.byProject.P).toEqual([]);
  });

  it('project.updated merges project into projects map', () => {
    seq = 0;
    const p = project();
    const s = reduce(initialState, ev({ t: 'project.updated', project: p }));
    expect(s.projects['P']).toEqual(p);
  });

  it('project.updated with visible=false keeps the project in state', () => {
    seq = 0;
    const p = project({ visible: false });
    const s = reduce(initialState, ev({ t: 'project.updated', project: p }));
    expect(s.projects['P']).toEqual(p);
  });

  it('applySnapshot hydrates slices from snapshot.slices into byId/byProject', () => {
    const snapSlices = [slice('P:A', 'P'), slice('P:B', 'P'), slice('Q:C', 'Q')];
    const s = applySnapshot(initialState, { projects: [], sessions: [], interactions: [], slices: snapSlices, lastSeq: 3 });
    expect(Object.keys(s.slices.byId).sort()).toEqual(['P:A', 'P:B', 'Q:C']);
    expect(s.slices.byProject.P).toEqual(['P:A', 'P:B']);
    expect(s.slices.byProject.Q).toEqual(['Q:C']);
  });

  it('applySnapshot with no slices field yields empty slice indexes', () => {
    const s = applySnapshot(initialState, { projects: [], sessions: [], interactions: [], lastSeq: 0 });
    expect(s.slices.byId).toEqual({});
    expect(s.slices.byProject).toEqual({});
  });

  it('a gate interaction resolved as stale is removed from interactions state', () => {
    seq = 0;
    const gate: Interaction = {
      id: 'i', projectId: 'P', sessionId: null, sliceId: 'P:A', agentRef: null,
      kind: 'gate', payload: { kind: 'gate', text: 'Proceed?', options: ['approve', 'reject'], source: 'x' },
      status: 'pending', answer: null, createdAt: 'x', answeredAt: null,
    };
    let s = reduce(initialState, ev({ t: 'interaction.raised', interaction: gate }));
    expect(s.interactions.i).toBeTruthy();
    s = reduce(s, ev({ t: 'interaction.resolved', interaction: { ...gate, status: 'stale' } }));
    expect(s.interactions.i).toBeUndefined();
    expect(s.interactions).toEqual({});
  });
});
