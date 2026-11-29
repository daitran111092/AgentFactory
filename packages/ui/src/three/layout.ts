import * as THREE from 'three';
import { CHAT_FRAC } from '../components/wf-layout.ts';

/** The stage panel down the right edge (spec decision 8), px. */
export const PANEL = { width: 118, top: 60, gap: 8, margin: 12 } as const;
/** Share of the canvas height the hero span (floor → rocket top) fills, and the camera pitch (degrees, + up / − down):
 *  looking slightly down so the pad's top surface shows (hero polish 4). */
export const HERO_FILL = 0.7, HERO_TILT_DEG = -15;
/** Where the engineer stands (world): front-left of the pad, just off it, facing it (spec decision 7); no nearer the camera
 *  than the pad's front rim, so the pitched-down view keeps its feet in frame (hero polish 4). */
export const ENGINEER_HERO = { x: -0.66, z: 0.6 } as const;
/** Rocket height at model scale 1 (it stands on the pad top), and the headroom framed above its nose. */
export const ROCKET_H = 0.98, ROCKET_HEADROOM = 0.05;

/** With the tower up (finish / ready) the framed span grows to its top, and the fill with it, so the tower top stays clear
 *  of the crumbs / chips while the rocket stays the subject; TOWER_OVER_NOSE: the standing tower's top above the rocket's
 *  nose (content units, measured: 1.465 vs 1.177; a hair under, so a standing tower reaches the full fill). */
export const HERO_FILL_TOWER = 0.74;
const TOWER_OVER_NOSE = 0.28;
/** The framed span (floor → the higher of the hero's top (`heroH` tall, its profile height) and the tower top, plus headroom) and the share of the height
 *  it fills: HERO_FILL with no tower, easing to HERO_FILL_TOWER as the tower climbs past the nose (continuous in `towerTop`). */
export function heroSpan(padTop: number, towerTop = 0, heroH = ROCKET_H): { bottom: number; top: number; fill: number } {
  const nose = padTop + heroH, t = Math.min(1, Math.max(0, towerTop - nose) / TOWER_OVER_NOSE);
  return { bottom: 0, top: Math.max(nose, towerTop) + ROCKET_HEADROOM, fill: HERO_FILL + (HERO_FILL_TOWER - HERO_FILL) * t };
}

/** Px span between the chat column and the panel: the hero stage is centred in it. */
export function heroArea(w: number): { left: number; right: number } {
  return { left: CHAT_FRAC * w, right: Math.max(CHAT_FRAC * w + 1, w - PANEL.width - 2 * PANEL.margin) };
}
/** Panel cells (px, top-left origin): a column at the right edge, never left of the chat, one per stage, no overlap. */
export function panelCells(n: number, w: number, h: number): { x: number; y: number; w: number; h: number }[] {
  const cw = Math.min(PANEL.width, Math.max(1, w - CHAT_FRAC * w - 2 * PANEL.margin));
  const x = Math.max(CHAT_FRAC * w, w - PANEL.margin - cw);
  const ch = Math.max(1, Math.min(110, (h - PANEL.top - PANEL.margin - PANEL.gap * (n - 1)) / Math.max(1, n)));
  return Array.from({ length: n }, (_, i) => ({ x, y: PANEL.top + i * (ch + PANEL.gap), w: cw, h: ch }));
}
/** Shift the projection so the camera's look point sits at the centre of the px span [left, right] (spec decision 6). */
export function frameBetween(camera: THREE.PerspectiveCamera, w: number, h: number, left: number, right: number): void {
  const cx = (left + right) / 2, fullW = 2 * cx;                            // a virtual canvas centred on cx; we render its left w px
  camera.aspect = fullW / h;
  camera.setViewOffset(fullW, h, 0, 0, w, h);
  camera.updateProjectionMatrix();
}
/** Px kept clear between the hero (engineer, pad rim) and the chat edge / panel; the engineer's half-width, world. */
const HERO_SIDE_PX = PANEL.margin, ENGINEER_HALF_W = 0.06;
/** Share of the lower half-height the pad's near rim (on the floor) may reach below the screen centre; the most the look
 *  point drops (share of the span) to get it there. */
const NEAR_RIM_FILL = 0.97, LOOK_DROP_MAX = 0.15;
/** Share of the upper half-height the span top may reach above the screen centre after that drop (crumbs / chips above). */
const TOP_KEEP = 0.8;
/**
 * Fixed hero view: camera on +z, pitched HERO_TILT_DEG (down) at the middle of `span` (content y, floor → rocket top),
 * as far as makes the span fill HERO_FILL of the height — or further, when the window is narrow, so the pad
 * (`extent`: its rim's world x at the stage centre, a disc) and the engineer at ENGINEER_HERO both stay inside
 * heroArea(w) with HERO_SIDE_PX to spare (frameBetween centres the look point there; it keeps the vertical fov).
 * Pitched down, the look point drops a little (then the camera backs off, if need be) so the pad's near rim on the floor
 * sits inside the bottom edge.
 * `fill`: the share of the height the span fills (heroSpan's, with the tower up).
 */
export function heroView(w: number, h: number, fovDeg: number, span: { bottom: number; top: number }, extent: { left: number; right: number } = { left: 0, right: 0 }, fill = HERO_FILL): { pos: THREE.Vector3; look: THREE.Vector3 } {
  const tilt = THREE.MathUtils.degToRad(HERO_TILT_DEG), half = THREE.MathUtils.degToRad(fovDeg) / 2;
  const H = span.top - span.bottom, mid = span.bottom + H / 2;
  const look = new THREE.Vector3(0, mid, 0), fwd = new THREE.Vector3(0, Math.sin(tilt), -Math.cos(tilt));
  let d = (H / (fill * 2 * Math.tan(half))) * Math.cos(tilt);
  // A point p sits |x| px·depth/F off the look point's screen x, depth = d + (p − look)·fwd: the smallest d that keeps it in.
  const F = h / 2 / Math.tan(half), a = heroArea(w), room = Math.max(1, (a.right - a.left) / 2 - HERO_SIDE_PX);
  const fit = (x: number, y: number, z: number) => { d = Math.max(d, (F * Math.abs(x)) / room - ((y - mid) * fwd.y + z * fwd.z)); };
  fit(ENGINEER_HERO.x - ENGINEER_HALF_W, 0, ENGINEER_HERO.z);
  for (let k = 0; k < 32; k++) {                                            // the rim, a disc on the floor
    const t = (k / 32) * Math.PI * 2, c = Math.cos(t), sn = Math.sin(t);
    const r = c < 0 ? -extent.left : extent.right;
    fit(c * r, span.bottom, sn * r);
  }
  // Looking down, the pad's near rim (or the engineer's feet) on the floor drops lowest on screen: lower the look point (and the camera with it, same
  // distance) until that rim sits NEAR_RIM_FILL inside the bottom edge — at most LOOK_DROP_MAX of the span.
  const up = { y: Math.cos(tilt), z: Math.sin(tilt) }, rNear = Math.max(-extent.left, extent.right, ENGINEER_HERO.z), T = Math.tan(half) * NEAR_RIM_FILL;
  const by = span.bottom - mid;                                             // near rim (0, bottom, rNear) relative to the look point
  const drop = (-T * (d + by * fwd.y + rNear * fwd.z) - by * up.y - rNear * up.z) / (up.y + T * fwd.y);
  const Tt = Math.tan(half) * TOP_KEEP, topRoom = (Tt * d) / (up.y - Tt * fwd.y) - (span.top - mid);   // the span top stays clear of the crumbs
  look.y -= Math.max(0, Math.min(drop, LOOK_DROP_MAX * H, topRoom));
  const ry = span.bottom - look.y;                                          // still below the edge: back off just enough
  d = Math.max(d, Math.abs(ry * up.y + rNear * up.z) / T - (ry * fwd.y + rNear * fwd.z));
  return { pos: new THREE.Vector3(0, look.y - Math.sin(tilt) * d, Math.cos(tilt) * d), look };
}
/** Uniform scale that makes a `modelHeight` engineer a tenth of a `rocketHeight` rocket. */
export const engineerScale = (modelHeight: number, rocketHeight: number): number => (0.1 * rocketHeight) / modelHeight;
/** One step of a yaw from `current` toward `target` the short way round, at most `maxStep`. */
export function turnToward(current: number, target: number, maxStep: number): number {
  let d = (target - current) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2;
  return current + Math.sign(d) * Math.min(Math.abs(d), maxStep);
}
/** User zoom: 1 = the fixed rest distance, smaller = closer. One wheel / pinch step, clamped. */
export const ZOOM_MIN = 0.45, ZOOM_MAX = 1.6;
export function zoomStep(zoom: number, deltaY: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom * Math.exp(Math.max(-1, Math.min(1, deltaY * 0.0015)))));
}
