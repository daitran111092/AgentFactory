import { describe, it, expect } from 'vitest';
import { splitParts } from '../src/three/parts.ts';

const GROUPS = [[2, 13], [9, 11, 12, 23], [10], [3], [4], [5]];   // 10 parts in 6 groups
const TRIS: Record<number, number> = { 2: 3000, 13: 900, 9: 1600, 11: 1600, 12: 1300, 23: 100, 10: 2900, 3: 3500, 4: 3200, 5: 2900 };
const tris = (p: number) => TRIS[p] ?? 100;
const flat = GROUPS.flat();

describe('splitParts', () => {
  it('n = 1: the whole rocket', () => expect(splitParts(GROUPS, tris, 1)).toEqual([flat]));
  it('n = groups: the groups themselves', () => expect(splitParts(GROUPS, tris, 6)).toEqual(GROUPS));
  it('n < groups: whole groups merged, contiguous, balanced, all covered', () => {
    const r = splitParts(GROUPS, tris, 3);
    expect(r).toHaveLength(3);
    expect(r.flat()).toEqual(flat);
    for (const chunk of r) expect(GROUPS.some((g) => g[0] === chunk[0])).toBe(true);   // starts on a group boundary
    const w = r.map((c) => c.reduce((s, p) => s + tris(p), 0));
    expect(Math.max(...w) / Math.min(...w)).toBeLessThan(3);
  });
  it('groups < n ≤ parts: finer runs of parts, all covered once', () => {
    const r = splitParts(GROUPS, tris, 8);
    expect(r).toHaveLength(8);
    expect(r.flat()).toEqual(flat);
    for (const c of r) expect(c.length).toBeGreaterThan(0);
  });
  it('n = parts: one part each', () => expect(splitParts(GROUPS, tris, 10)).toEqual(flat.map((p) => [p])));
  it('n > parts: tasks reuse single parts in order', () => {
    const r = splitParts(GROUPS, tris, 15);
    expect(r).toHaveLength(15);
    expect(r[0]).toEqual([2]); expect(r[14]).toEqual([5]);
    expect(new Set(r.flat())).toEqual(new Set(flat));
  });
  it('n < 1 is treated as 1', () => expect(splitParts(GROUPS, tris, 0)).toEqual([flat]));
});
