import { describe, it, expect } from 'vitest';
import type { ZoneDTO } from '@af/shared';
import { applySnapshot, initialState, reduce } from '../src/state/reduce.ts';

const z = (projectId: string, key: string): ZoneDTO => ({ id: `${projectId}:${key}`, projectId, key, label: key, rawKeys: [key] });

describe('zones in the UI store', () => {
  it('groups snapshot zones by project', () => {
    const s = applySnapshot(initialState, { projects: [], sessions: [], interactions: [], zones: [z('P', 'a'), z('P', 'b'), z('Q', 'c')], lastSeq: 0 });
    expect(s.zones).toEqual({ P: [z('P', 'a'), z('P', 'b')], Q: [z('Q', 'c')] });
  });
  it('zones.updated replaces one project list', () => {
    const s0 = applySnapshot(initialState, { projects: [], sessions: [], interactions: [], zones: [z('P', 'a'), z('Q', 'c')], lastSeq: 0 });
    const s1 = reduce(s0, { t: 'zones.updated', projectId: 'P', zones: [z('P', 'x')], seq: 1, at: '' });
    expect(s1.zones).toEqual({ P: [z('P', 'x')], Q: [z('Q', 'c')] });
  });
});
