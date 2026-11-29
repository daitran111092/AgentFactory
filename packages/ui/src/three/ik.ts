import { ARM } from './rig.ts';

export interface ArmAngles { yaw: number; shoulder: number; elbow: number; wrist: number }
const [bx] = ARM.joints.base, [sx, sy] = ARM.joints.S, [ex, ey] = ARM.joints.E, [wx0, wy0] = ARM.joints.W, [tx0, ty0] = ARM.joints.tip;
const L1 = Math.hypot(ex - sx, ey - sy), L2 = Math.hypot(wx0 - ex, wy0 - ey);
const A1 = Math.atan2(ey - sy, ex - sx), A2 = Math.atan2(wy0 - ey, wx0 - ex);
const OFF = [tx0 - wx0, ty0 - wy0];

/** Never reach further than this share of the full arm length: the elbow always stays visibly bent (spec decision 12). */
export const REACH_MAX = 0.9;

/** Two-link IK in the arm plane after a yaw about the base (elbow up, as the model rests). Target in arm-local units (before scale). */
export function solveArm([x, y, z]: [number, number, number]): ArmAngles {
  const yaw = Math.atan2(-z, x - bx);
  const r = Math.hypot(x - bx, z);
  const px = bx + r - OFF[0], py = y - OFF[1];                        // wrist target in the plane
  let d = Math.hypot(px - sx, py - sy);
  d = Math.min(Math.max(d, Math.abs(L1 - L2) + 1e-6), (L1 + L2) * REACH_MAX);
  const th1 = Math.atan2(py - sy, px - sx) + Math.acos((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d));
  const exn = sx + Math.cos(th1) * L1, eyn = sy + Math.sin(th1) * L1;
  const th2 = Math.atan2(py - eyn, px - exn);
  const shoulder = th1 - A1, elbow = th2 - A2 - shoulder;
  return { yaw, shoulder, elbow, wrist: -(shoulder + elbow) };
}

/** Forward kinematics of the same chain (tests). */
export function tipOf(a: ArmAngles): [number, number, number] {
  const t1 = A1 + a.shoulder, t2 = t1 + (A2 - A1) + a.elbow;
  const wx = sx + Math.cos(t1) * L1 + Math.cos(t2) * L2, wy = sy + Math.sin(t1) * L1 + Math.sin(t2) * L2;
  const px = wx + OFF[0], py = wy + OFF[1];                           // torch kept at rest orientation
  const r = px - bx;
  return [bx + r * Math.cos(a.yaw), py, -r * Math.sin(a.yaw)];
}

/** Interior angle at the elbow (π = straight). */
export function elbowBend(a: ArmAngles): number {
  const t1 = A1 + a.shoulder, t2 = t1 + (A2 - A1) + a.elbow;
  let d = Math.abs(((t2 - t1) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  if (d > Math.PI) d = 2 * Math.PI - d;
  return Math.PI - d;
}
