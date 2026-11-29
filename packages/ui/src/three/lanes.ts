// Parallel tasks (spec parallel-tasks §3-5): the lanes a stage shows at once, and the pad layout math for them. Pure.
import type { Scene } from './stage-queue.ts';
import type { StageState } from './stage-script.ts';

export type LaneStation = 'implement' | 'review' | 'fix';
/** A task in progress shown on the pad; `primary` = the scene's own task (the one whose transition plays). */
export interface Lane { i: number; station: LaneStation; primary: boolean }
export const MAX_LANES = 3;

const SCENE_STATION: Partial<Record<Scene['k'], LaneStation>> = { weld: 'implement', polish: 'implement', review: 'review', fix: 'fix', taskDone: 'review' };
const isLane = (s: string): s is LaneStation => s === 'implement' || s === 'review' || s === 'fix';

/** Every task started and not done in `st` (by number, uncapped). Stations, not `active`: a queued scene clears `active`. */
export function inProgress(st: StageState): { i: number; station: LaneStation }[] {
  return st.tasks.filter((t) => isLane(t.station)).map((t) => ({ i: t.i, station: t.station as LaneStation })).sort((a, b) => a.i - b.i);
}

/** The lanes of `scene` over `st` (the queue's `shown`): the scene task + the other in-progress tasks, ≤ MAX_LANES, by number. */
export function lanesOf(scene: Scene, st: StageState): Lane[] {
  const station = SCENE_STATION[scene.k];
  if (!station || !('task' in scene)) return [];
  const primary: Lane = { i: scene.task, station, primary: true };
  const others = inProgress(st).filter((t) => t.i !== scene.task).slice(0, MAX_LANES - 1).map((t) => ({ ...t, primary: false }));
  return [...others, primary].sort((a, b) => a.i - b.i);
}

/** Slot centres (content x) for `n` parts side by side on a pad of radius `padR`: equal slots across 2·padR. */
export function laneXs(n: number, padR: number): number[] {
  if (n <= 1) return [0];
  const w = (2 * padR) / n;
  return Array.from({ length: n }, (_, j) => -padR + w * (j + 0.5));
}
/** Uniform scale that fits a part `width` wide into its slot (90 %), never enlarging. */
export function laneScale(width: number, n: number, padR: number): number {
  if (n <= 1 || width <= 0) return 1;
  return Math.min(1, (0.9 * (2 * padR)) / n / width);
}

const needsArms = (s: string) => s === 'implement' || s === 'fix';
/** Lane index per arm [left, right]: the outermost lanes needing arms; a single one goes to the nearer arm (middle → left). */
export function armLanes(lanes: { station: LaneStation | 'done' }[], xs: number[]): [number | null, number | null] {
  const want = lanes.map((l, j) => (needsArms(l.station) ? j : -1)).filter((j) => j >= 0);
  if (!want.length) return [null, null];
  if (want.length === 1) return (xs[want[0]] ?? 0) <= 0 ? [want[0], null] : [null, want[0]];
  return [want[0], want[want.length - 1]];
}

/** Lane index per drone: the primary lane takes two drones, the others one each (one lane: all of them). */
export function droneLanes(lanes: Lane[], drones = 4): number[] {
  if (lanes.length <= 1) return Array(drones).fill(0);
  const p = Math.max(0, lanes.findIndex((l) => l.primary));
  if (lanes.length === 2) { const o = 1 - p; return Array.from({ length: drones }, (_, j) => (j < drones / 2 ? Math.min(p, o) : Math.max(p, o))); }
  const others = lanes.map((_, j) => j).filter((j) => j !== p);
  return [p, p, ...others].slice(0, drones);
}

/** Review lane beam `i` lands on: the projector eyes (i % eyes) split evenly over `reviewLanes`. */
export function beamLane(i: number, reviewLanes: number, eyes = 4): number {
  if (reviewLanes <= 1) return 0;
  return Math.min(reviewLanes - 1, Math.floor(((i % eyes) * reviewLanes) / eyes));
}
