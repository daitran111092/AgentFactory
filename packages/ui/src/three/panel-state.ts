// The parts panel (spec decision 8): one cell per task, holo until done, the scene's task framed; shown split → assemble.
import type { Scene } from './stage-queue.ts';
import type { StageState } from './stage-script.ts';
import { inProgress, lanesOf } from './lanes.ts';

export interface PanelCell { i: number; look: 'holo' | 'final'; active: boolean; present: boolean }
const SHOWN: ReadonlySet<Scene['k']> = new Set(['split', 'grid', 'weld', 'polish', 'review', 'fix', 'taskDone', 'assemble']);

/** Task scenes: every in-progress task is current on the panel (uncapped — the pad shows ≤ MAX_LANES, spec §6). */
const inProgressTasks = (scene: Scene, st: StageState): number[] => (lanesOf(scene, st).length ? inProgress(st).map((t) => t.i) : []);

export function panelOf(scene: Scene, k: number, st: StageState): PanelCell[] | null {
  if (!SHOWN.has(scene.k) || !st.n) return null;
  const task = 'task' in scene ? scene.task : null;
  const current = new Set<number | null>([task, ...inProgressTasks(scene, st)]);
  return st.tasks.map((t, idx) => {
    const done = t.station === 'done' || (scene.k === 'taskDone' && t.i === task && k >= 0.5);
    const present = scene.k === 'split' ? idx < Math.ceil(k * st.n) : scene.k === 'assemble' ? idx >= Math.floor(k * st.n) : true;
    return { i: t.i, look: done || scene.k === 'assemble' ? 'final' : 'holo', active: current.has(t.i), present };
  });
}
