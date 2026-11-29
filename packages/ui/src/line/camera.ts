import type { Rect } from './types.ts';

export interface Camera { x: number; y: number; z: number }
/** Canvas size in CSS pixels (the DPR factor is applied only when drawing). */
export interface Viewport { w: number; h: number }

export const Z_MIN = 0.05;
export const Z_MAX = 3;
export const clampZ = (z: number): number => Math.max(Z_MIN, Math.min(Z_MAX, z));

export function worldToScreen(c: Camera, vp: Viewport, wx: number, wy: number): [number, number] {
  return [(wx - c.x) * c.z + vp.w / 2, (wy - c.y) * c.z + vp.h / 2];
}

export function screenToWorld(c: Camera, vp: Viewport, sx: number, sy: number): [number, number] {
  return [(sx - vp.w / 2) / c.z + c.x, (sy - vp.h / 2) / c.z + c.y];
}

export function fitBounds(b: Rect, vp: Viewport, pad = 56): Camera {
  const w = Math.max(1, vp.w - pad * 2);
  const h = Math.max(1, vp.h - pad * 2);
  const z = clampZ(Math.min(w / Math.max(1, b.w), h / Math.max(1, b.h)));
  return { x: b.x + b.w / 2, y: b.y + b.h / 2, z };
}

/** `fitBounds` into the part of the viewport right of `leftFrac` (the floating chat covers the rest). */
export function fitBoundsIn(b: Rect, vp: Viewport, leftFrac: number, pad = 56): Camera {
  if (leftFrac <= 0) return fitBounds(b, vp, pad);
  const area = { w: vp.w * (1 - leftFrac), h: vp.h };
  const c = fitBounds(b, area, pad);
  // The area's centre sits leftFrac·w/2 right of the viewport centre: move the camera left by that, in world units.
  return { ...c, x: c.x - (vp.w * leftFrac) / 2 / c.z };
}

export interface CameraAnim { from: Camera; to: Camera; t0: number; dur: number }

export const easeInOutCubic = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export function flyTo(from: Camera, to: Camera, now: number, dur = 450): CameraAnim {
  return { from, to: { ...to, z: clampZ(to.z) }, t0: now, dur };
}

/** Time-based, so a frame skipped while the tab is hidden just lands at the end. */
export function stepCamera(a: CameraAnim, now: number): { cam: Camera; done: boolean } {
  const k = a.dur <= 0 ? 1 : Math.min(1, Math.max(0, (now - a.t0) / a.dur));
  const e = easeInOutCubic(k);
  const lz = Math.log(a.from.z) + (Math.log(a.to.z) - Math.log(a.from.z)) * e;
  return {
    cam: { x: a.from.x + (a.to.x - a.from.x) * e, y: a.from.y + (a.to.y - a.from.y) * e, z: Math.exp(lz) },
    done: k >= 1,
  };
}

/** Wheel zoom around the cursor (port of the mockup's wheel handler). */
export function zoomAt(c: Camera, vp: Viewport, sx: number, sy: number, deltaY: number): Camera {
  const [wx, wy] = screenToWorld(c, vp, sx, sy);
  const z = clampZ(c.z * Math.exp(-deltaY * 0.0016));
  return { z, x: wx - (sx - vp.w / 2) / z, y: wy - (sy - vp.h / 2) / z };
}

export function panBy(c: Camera, dx: number, dy: number): Camera {
  return { ...c, x: c.x - dx / c.z, y: c.y - dy / c.z };
}
