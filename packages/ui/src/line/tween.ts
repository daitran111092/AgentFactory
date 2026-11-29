import type { Scene, SceneNode } from './types.ts';

type Pt = [number, number];
/**
 * A unit riding the belt from where it was drawn to where the new scene puts it (a station change), or popping in
 * place (a new unit, or one that changed shape: idea → spec → plan…). Times in seconds, the draw loop's clock.
 */
export interface Tween { id: string; path: Pt[]; t0: number; dur: number; pop: boolean; ghost?: SceneNode }

const POP = 0.35, SPEED = 700;
const len = (p: Pt[]) => p.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0);
const easeIO = (k: number) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);

function pointAt(path: Pt[], k: number): Pt {
  const total = len(path);
  let r = k * total;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1], [bx, by] = path[i], d = Math.hypot(bx - ax, by - ay);
    if (r <= d && d > 0) return [ax + ((bx - ax) * r) / d, ay + ((by - ay) * r) / d];
    r -= d;
  }
  return path[path.length - 1];
}

/**
 * Tweens for the unit nodes of `next` against what was last drawn (`prev`); `route` shapes the ride along the belts.
 * A unit gone from `next` rides to `exit(it)` as a ghost and vanishes there (no spot ⇒ it just disappears).
 */
export function diffTweens(prev: Scene | null, next: Scene, now: number, route: (a: Pt, b: Pt) => Pt[],
  exit: (n: SceneNode) => Pt | null = () => null): Tween[] {
  if (!prev) return [];
  const after = new Set(next.nodes.map((n) => n.id));
  const before = new Map(prev.nodes.filter((n) => n.kind === 'unit').map((n) => [n.id, n]));
  const out: Tween[] = [];
  for (const n of next.nodes) {
    if (n.kind !== 'unit' || n.key.startsWith('more-')) continue;
    const p = before.get(n.id);
    if (!p) { out.push({ id: n.id, path: [[n.x, n.y]], t0: now, dur: POP, pop: true }); continue; }
    const moved = Math.hypot(n.x - p.x, n.y - p.y) > 1;
    if (!moved && p.shape === n.shape) continue;
    const path = moved ? route([p.x, p.y], [n.x, n.y]) : [[n.x, n.y] as Pt];
    out.push({ id: n.id, path, t0: now, dur: moved ? Math.min(1.6, Math.max(0.6, len(path) / SPEED)) : POP, pop: p.shape !== n.shape });
  }
  for (const p of before.values()) {
    const to = after.has(p.id) || p.key.startsWith('more-') ? null : exit(p);
    if (!to) continue;
    const path = route([p.x, p.y], to);
    out.push({ id: p.id, path, t0: now, dur: Math.min(1.6, Math.max(0.6, len(path) / SPEED)), pop: false, ghost: { ...p, select: null } });
  }
  return out;
}

/** `scene` with every live tween applied (position along its path, a pop scale on arrival); `live` = tweens still running. */
export function tweened(scene: Scene, tweens: Tween[], now: number): { scene: Scene; live: Tween[] } {
  const live = tweens.filter((tw) => now < tw.t0 + tw.dur + (tw.pop ? POP : 0));
  if (!live.length) return { scene, live };
  const ghosts = live.filter((tw) => tw.ghost).map((tw) => tw.ghost!);
  const by = new Map(live.map((tw) => [tw.id, tw]));
  const nodes = [...scene.nodes, ...ghosts].map((n) => {
    const tw = by.get(n.id);
    if (!tw) return n;
    const k = Math.min(1, Math.max(0, (now - tw.t0) / tw.dur));
    const moving = tw.path.length > 1 && k < 1;
    const [x, y] = moving ? pointAt(tw.path, easeIO(k)) : tw.path[tw.path.length - 1];
    // The pop plays once the unit is in place (straight away for one that didn't move).
    const since = now - tw.t0 - (tw.path.length > 1 ? tw.dur : 0);
    const s = tw.pop && since >= 0 && since < POP ? 1 + 0.45 * Math.sin((since / POP) * Math.PI) : 1;
    return { ...n, x, y, w: n.w * s, h: n.h * s, ...(moving ? { moving: true } : {}) };
  });
  return { scene: { ...scene, nodes }, live };
}
