// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import type { LineUnit, SessionLineDTO } from '@af/shared';
import { clearedChip, deliveredRoots, withoutCleared, loadCleared, loadAllCleared, saveCleared } from '../src/line/line-clear.ts';

const U = (id: string, kind: LineUnit['kind'], station: LineUnit['station'], state: LineUnit['state'], over: Partial<LineUnit> = {}): LineUnit =>
  ({ id, kind, title: id, parentId: null, rootId: id, station, state, since: null, ...over });
const line = (units: LineUnit[], over: Partial<SessionLineDTO> = {}): SessionLineDTO =>
  ({ sessionId: 's1', mode: 'superpowers', units, workers: [], asks: [], recent: [], warning: null, updatedAt: '2026-10-02T09:00:00Z', ...over });

const shipped = [
  U('idea:1', 'idea', 'brainstorm', 'done'),
  U('spec:a', 'spec', 'spec', 'done', { parentId: 'idea:1', rootId: 'idea:1' }),
  U('rocket:a', 'rocket', 'delivered', 'done', { parentId: 'spec:a', rootId: 'idea:1' }),
];
const open = [
  U('idea:2', 'idea', 'brainstorm', 'done'),
  U('task:idea:2', 'task', 'implement', 'active', { parentId: 'idea:2', rootId: 'idea:2' }),
];

beforeEach(() => localStorage.clear());

describe('deliveredRoots', () => {
  it('lists the roots whose whole branch is done, not the ones still open', () => {
    expect(deliveredRoots(line([...shipped, ...open]))).toEqual(['idea:1']);
  });
});

describe('withoutCleared', () => {
  it('drops the cleared roots with their whole branch and the workers bound to them', () => {
    const l = line([...shipped, ...open], { workers: [
      { ref: 'a', role: 'x', description: '', station: 'implement', unitId: 'spec:a' },
      { ref: 'b', role: 'x', description: '', station: 'implement', unitId: 'task:idea:2' },
      { ref: 'c', role: 'x', description: '', station: 'brainstorm' },
    ] });
    const out = withoutCleared(l, ['idea:1']);
    expect(out.units.map((u) => u.id)).toEqual(['idea:2', 'task:idea:2']);
    expect(out.workers.map((w) => w.ref)).toEqual(['b', 'c']);
  });

  it('nothing cleared → the same line object', () => {
    const l = line(shipped);
    expect(withoutCleared(l, [])).toBe(l);
    expect(withoutCleared(l, ['idea:9'])).toBe(l);
  });

  it('work delivered after the clear still shows', () => {
    const later = [U('bl:new', 'rocket', 'delivered', 'done')];
    const out = withoutCleared(line([...shipped, ...later]), ['idea:1']);
    expect(out.units.map((u) => u.id)).toEqual(['bl:new']);
  });
});

describe('clearedChip (sidebar chip follows the clear)', () => {
  it('delivered rockets get no chip, cleared or not', () => {
    expect(clearedChip(line(shipped), [])).toBeNull();
    const two = [...shipped, U('idea:3', 'idea', 'brainstorm', 'done'), U('rocket:c', 'rocket', 'delivered', 'done', { parentId: 'idea:3', rootId: 'idea:3' })];
    expect(clearedChip(line(two), [])).toBeNull();
    expect(clearedChip(line(two), ['idea:1'])).toBeNull();
  });

  it('everything cleared: no chip (not a fresh "Brainstorm"); open work keeps its chip', () => {
    expect(clearedChip(line(shipped), ['idea:1'])).toBeNull();
    expect(clearedChip(line([...shipped, U('bl:q', 'idea', 'brainstorm', 'waiting')]), ['idea:1'])).toBeNull();
    expect(clearedChip(line([...shipped, ...open]), ['idea:1'])?.text).toBe('⚙ Build');
  });
});

describe('cleared store', () => {
  it('loadAllCleared reads every session', () => {
    saveCleared('s1', ['idea:1']);
    expect(loadAllCleared()).toEqual({ s1: ['idea:1'] });
  });


  it('keeps ids per session across loads', () => {
    saveCleared('s1', ['idea:1']);
    saveCleared('s2', ['bl:x']);
    expect(loadCleared('s1')).toEqual(['idea:1']);
    expect(loadCleared('s2')).toEqual(['bl:x']);
    expect(loadCleared('s3')).toEqual([]);
  });

  it('broken storage value → empty', () => {
    localStorage.setItem('af.lineCleared', '{oops');
    expect(loadCleared('s1')).toEqual([]);
  });
});
