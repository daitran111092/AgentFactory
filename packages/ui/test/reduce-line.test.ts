import { describe, it, expect } from 'vitest';
import type { AppEvent, SessionLineDTO } from '@af/shared';
import { applySnapshot, initialState, reduce } from '../src/state/reduce.ts';

const line = (sessionId: string, mode: SessionLineDTO['mode'] = 'chat'): SessionLineDTO =>
  ({ sessionId, mode, units: [], workers: [], asks: [], recent: [], warning: null, updatedAt: '2026-09-30T10:00:00Z' });
const at = '2026-09-30T10:00:00Z';

describe('lines in the UI store', () => {
  it('snapshot, updated, removed, session.removed', () => {
    let s = applySnapshot(initialState, { projects: [], sessions: [], interactions: [], lines: [line('s1')], lastSeq: 1 });
    expect(Object.keys(s.lines)).toEqual(['s1']);
    s = reduce(s, { t: 'line.updated', line: line('s1', 'superpowers'), seq: 2, at } as AppEvent);
    s = reduce(s, { t: 'line.updated', line: line('s2'), seq: 3, at } as AppEvent);
    expect(s.lines.s1.mode).toBe('superpowers');
    s = reduce(s, { t: 'line.removed', sessionId: 's2', seq: 4, at } as AppEvent);
    expect(Object.keys(s.lines)).toEqual(['s1']);
    s = reduce(s, { t: 'session.removed', sessionId: 's1', projectId: 'p', seq: 5, at } as AppEvent);
    expect(s.lines).toEqual({});
    expect(s.pending).toEqual({});
  });
});
