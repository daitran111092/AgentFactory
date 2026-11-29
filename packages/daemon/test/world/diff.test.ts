import { describe, it, expect } from 'vitest';
import { computeDiff } from '../../src/world/diff.ts';
import type { Slice, GateSignal } from '@af/shared';

const sl = (localId: string, projectId = 'P', extras: Partial<Slice> = {}): Slice => ({
  id: `${projectId}:${localId}`, localId, projectId, title: localId,
  lifecycle: 'in-progress', lifecycleRaw: 'in-progress',
  currentStage: 'S3', nextHumanGate: null, components: [], branch: null,
  source: `/tmp/${projectId}/${localId}.md`, hasPendingGate: false,
  ...extras,
});
const g = (sliceId: string, text = 't', source = 'src'): GateSignal => ({
  sliceId, text, options: ['approve', 'reject'], source,
});

describe('computeDiff', () => {
  it('flags all slices as added when prev empty', () => {
    const d = computeDiff([], [sl('A'), sl('B')], new Map(), []);
    expect(d.added.map((s) => s.localId).sort()).toEqual(['A', 'B']);
    expect(d.updated).toEqual([]);
    expect(d.removed).toEqual([]);
  });

  it('flags disappeared slices as removed', () => {
    const d = computeDiff([sl('A'), sl('B')], [sl('A')], new Map(), []);
    expect(d.removed).toEqual(['P:B']);
  });

  it('flags updated slice when any observable field changes', () => {
    const before = sl('A', 'P', { lifecycle: 'in-progress' });
    const after  = sl('A', 'P', { lifecycle: 'done', lifecycleRaw: 'done' });
    const d = computeDiff([before], [after], new Map(), []);
    expect(d.updated).toHaveLength(1);
    expect(d.added).toEqual([]);
  });

  it('emits newGates for gates not previously observed', () => {
    const gates = [g('P:A', 'need approval', 'file.md#foo')];
    const d = computeDiff([sl('A')], [sl('A')], new Map(), gates);
    expect(d.newGates).toHaveLength(1);
  });

  it('emits closedGateIds for gates gone from adapter output', () => {
    const prevGates = new Map([['P:A::file.md#foo', { id: 'int-1', text: 't' }]]);
    const d = computeDiff([sl('A')], [sl('A')], prevGates, []);
    expect(d.closedGateIds).toEqual(['int-1']);
  });

  it('does not duplicate an existing gate', () => {
    const prevGates = new Map([['P:A::src', { id: 'int-1', text: 't' }]]);
    const d = computeDiff([sl('A')], [sl('A')], prevGates, [g('P:A', 't', 'src')]);
    expect(d.newGates).toEqual([]);
    expect(d.closedGateIds).toEqual([]);
  });

  it('I3: a same-key gate whose text changed closes the old interaction and raises the new ask', () => {
    const prevGates = new Map([['P:A::src', { id: 'int-1', text: 'Approve S3' }]]);
    const d = computeDiff([sl('A')], [sl('A')], prevGates, [g('P:A', 'Approve S4', 'src')]);
    expect(d.closedGateIds).toEqual(['int-1']);
    expect(d.newGates.map((x) => x.text)).toEqual(['Approve S4']);
  });
});
