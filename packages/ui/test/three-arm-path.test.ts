import { describe, it, expect } from 'vitest';
import { weldPath } from '../src/three/arm-path.ts';

describe('weldPath (spec decision 13)', () => {
  it('stays inside the part height and wanders sideways a little', () => {
    const p = weldPath(1);
    for (let t = 0; t < 60; t += 0.13) { const s = p(t, false); expect(s.y01).toBeGreaterThanOrEqual(0.08 - 1e-9); expect(s.y01).toBeLessThanOrEqual(0.92 + 1e-9); expect(Math.abs(s.dx)).toBeLessThanOrEqual(0.06 + 1e-9); }
  });
  it('is not a regular up/down sweep: direction changes at irregular gaps', () => {
    const p = weldPath(2); const turns: number[] = []; let prev = p(0, false).y01, dir = 0;
    for (let t = 0.05; t < 40; t += 0.05) { const y = p(t, false).y01; const d = Math.sign(y - prev); if (d && dir && d !== dir) turns.push(t); if (d) dir = d; prev = y; }
    const gaps = turns.slice(1).map((t, i) => t - turns[i]);
    expect(gaps.length).toBeGreaterThan(5);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeGreaterThan(0.5);
  });
  it('two arms (different seeds) are not in step', () => {
    const a = weldPath(1), b = weldPath(2); let same = 0;
    for (let t = 0; t < 30; t += 0.25) if (Math.abs(a(t, false).y01 - b(t, false).y01) < 0.05) same++;
    expect(same).toBeLessThan(40);
  });
  it('reduced motion: a fixed mid pose', () => { const p = weldPath(3); expect(p(0, true)).toEqual(p(17, true)); expect(p(5, true).y01).toBeCloseTo(0.5); });
});
