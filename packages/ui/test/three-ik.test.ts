import { describe, it, expect } from 'vitest';
import { REACH_MAX, elbowBend, solveArm, tipOf } from '../src/three/ik.ts';
import { ARM } from '../src/three/rig.ts';

describe('solveArm', () => {
  it('rest target → zero deltas', () => {
    const a = solveArm(ARM.joints.tip);
    for (const v of Object.values(a)) expect(v).toBeCloseTo(0, 5);
  });
  it('reachable targets are reached (FK round trip), torch keeps its orientation', () => {
    for (const t of [[0.35, 0.45, 0], [0.3, 0.7, 0.15], [0.2, 0.35, -0.2]] as [number, number, number][]) {
      const a = solveArm(t); const p = tipOf(a);
      expect(Math.hypot(p[0] - t[0], p[1] - t[1], p[2] - t[2])).toBeLessThan(1e-3);
      expect(a.shoulder + a.elbow + a.wrist).toBeCloseTo(0, 6);
    }
  });
  it('out of reach: stretches toward it without NaN', () => {
    const a = solveArm([3, 0.5, 0]);
    for (const v of Object.values(a)) expect(Number.isFinite(v)).toBe(true);
  });
});

describe('arms never straighten (spec decision 12)', () => {
  it('every reachable or far target keeps the elbow bent ≤ 160°', () => {
    for (const x of [0.1, 0.3, 0.6, 0.9, 1.4]) for (const y of [0, 0.3, 0.7, 1.1]) for (const z of [-0.2, 0, 0.2]) {
      const a = solveArm([x, y, z]);
      expect(elbowBend(a)).toBeLessThanOrEqual((160 * Math.PI) / 180);
      // elbow-up branch, independent of angle convention: FK elbow lies above the shoulder→wrist line (cross > 0)
      const [sx, sy] = ARM.joints.S, [ex, ey] = ARM.joints.E, [wx, wy] = ARM.joints.W;
      const L1 = Math.hypot(ex - sx, ey - sy), L2 = Math.hypot(wx - ex, wy - ey);
      const A1 = Math.atan2(ey - sy, ex - sx), A2 = Math.atan2(wy - ey, wx - ex);
      const t1 = A1 + a.shoulder, t2 = A2 + a.shoulder + a.elbow;
      const E = [L1 * Math.cos(t1), L1 * Math.sin(t1)], W = [E[0] + L2 * Math.cos(t2), E[1] + L2 * Math.sin(t2)];
      expect(W[0] * E[1] - W[1] * E[0]).toBeGreaterThan(0);
    }
  });
  it('REACH_MAX caps the stretch below full length', () => { expect(REACH_MAX).toBeLessThan(0.95); expect(elbowBend(solveArm([3, 0.5, 0]))).toBeLessThan(Math.PI * 0.95); });
});
