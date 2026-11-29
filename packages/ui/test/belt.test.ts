import { describe, it, expect } from 'vitest';
import { bezierPoints, sampleByArcLength, beltTone } from '../src/line/belt.ts';

describe('belt geometry', () => {
  it('bezier starts and ends on the given points with horizontal tangents', () => {
    const pts = bezierPoints([0, 0], [100, 50], 10);
    expect(pts).toHaveLength(11);
    expect(pts[0]).toEqual([0, 0]);
    expect(pts[10]).toEqual([100, 50]);
    expect(Math.abs(pts[1][1] - pts[0][1])).toBeLessThan(Math.abs(pts[1][0] - pts[0][0])); // leaves horizontally
    expect(Math.abs(pts[10][1] - pts[9][1])).toBeLessThan(Math.abs(pts[10][0] - pts[9][0])); // arrives horizontally
  });

  it('samples evenly by arc length and shifts with the offset', () => {
    const line: [number, number][] = [[0, 0], [100, 0]];
    expect(sampleByArcLength(line, 25, 0)).toEqual([[0, 0], [25, 0], [50, 0], [75, 0], [100, 0]]);
    expect(sampleByArcLength(line, 25, 10).map((p) => p[0])).toEqual([10, 35, 60, 85]);
    const bent: [number, number][] = [[0, 0], [10, 0], [10, 10]];
    expect(sampleByArcLength(bent, 5, 0)).toEqual([[0, 0], [5, 0], [10, 0], [10, 5], [10, 10]]);
    expect(sampleByArcLength([[0, 0]], 5, 0)).toEqual([]);
  });

  it('tone priority is ask > run > idle', () => {
    expect([beltTone(1, 3), beltTone(0, 1), beltTone(0, 0)]).toEqual(['ask', 'run', 'idle']);
  });
});
