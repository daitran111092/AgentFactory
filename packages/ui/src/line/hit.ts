import { worldToScreen, type Camera, type Viewport } from './camera.ts';
import type { Rect, Scene, SceneNode } from './types.ts';

/** ❓ bubble radius in CSS px — drawn and hit-tested at constant screen size. */
export const BADGE_R = 13;
const BADGE_HIT_R = 16;
/** 👋 marker radius on a unit (CSS px). */
export const WAIT_UNIT_R = 8;

export interface HitRegion { nodeId: string; part: 'body' | 'badge' | 'wait'; x: number; y: number; w: number; h: number }

export const isClickable = (n: SceneNode): boolean => n.target !== null || n.select !== null;

export function screenRect(n: SceneNode, cam: Camera, vp: Viewport): Rect {
  const [sx, sy] = worldToScreen(cam, vp, n.x, n.y);
  const w = n.w * cam.z, h = n.h * cam.z;
  return { x: sx - w / 2, y: sy - h / 2, w, h };
}

export function badgeCenterScreen(n: SceneNode, cam: Camera, vp: Viewport): [number, number] {
  const r = screenRect(n, cam, vp);
  return [r.x + r.w, r.y];
}

/** 👋 centre: a machine's top-right corner (like the ❓); a unit's top-left, clear of the machine bubble under it. */
export function waitCenterScreen(n: SceneNode, cam: Camera, vp: Viewport): [number, number] {
  const r = screenRect(n, cam, vp);
  return n.kind === 'unit' ? [r.x, r.y] : [r.x + r.w, r.y];
}

/** Bodies first, badges after: a badge overlapping a body wins (hitTest walks backwards). */
export function hitRegions(scene: Scene, cam: Camera, vp: Viewport): HitRegion[] {
  const out: HitRegion[] = [];
  for (const n of scene.nodes) if (isClickable(n)) out.push({ nodeId: n.id, part: 'body', ...screenRect(n, cam, vp) });
  for (const n of scene.nodes) {
    if (n.badge <= 0 || !n.ask) continue;
    const [bx, by] = badgeCenterScreen(n, cam, vp);
    out.push({ nodeId: n.id, part: 'badge', x: bx - BADGE_HIT_R, y: by - BADGE_HIT_R, w: BADGE_HIT_R * 2, h: BADGE_HIT_R * 2 });
  }
  // 👋 awaiting approval: a machine's bubble, or a unit's small marker, at the same corner (click opens the chat).
  for (const n of scene.nodes) {
    if (!n.wait) continue;
    const [bx, by] = waitCenterScreen(n, cam, vp);
    const r = n.kind === 'unit' ? WAIT_UNIT_R + 3 : BADGE_HIT_R;
    out.push({ nodeId: n.id, part: 'wait', x: bx - r, y: by - r, w: r * 2, h: r * 2 });
  }
  return out;
}

export function hitTest(regions: HitRegion[], sx: number, sy: number): HitRegion | null {
  for (let i = regions.length - 1; i >= 0; i--) {
    const r = regions[i];
    if (sx >= r.x && sx <= r.x + r.w && sy >= r.y && sy <= r.y + r.h) return r;
  }
  return null;
}

/** Screen centres (canvas-local CSS px) for the e2e canvas-click test. */
export function nodeCenters(regions: HitRegion[]): Record<string, [number, number]> {
  return Object.fromEntries(regions.map((r) => [
    r.part === 'body' ? r.nodeId : `${r.part}:${r.nodeId}`,
    [Math.round(r.x + r.w / 2), Math.round(r.y + r.h / 2)] as [number, number],
  ]));
}
