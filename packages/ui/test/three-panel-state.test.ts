import { describe, it, expect } from 'vitest';
import { panelOf } from '../src/three/panel-state.ts';
import type { StageState, TaskView } from '../src/three/stage-script.ts';

const T = (i: number, station: TaskView['station']): TaskView => ({ i, unitId: `t${i}`, title: `T${i}`, station, active: false, fixRounds: 0 });
const S = (tasks: TaskView[], phase: StageState['phase'] = 'build'): StageState => ({ rootId: 'idea:1', title: 'x', phase, since: null, n: tasks.length, tasks, bounded: false, finalFix: false, wait: null, ask: false, running: true });

describe('panelOf (spec decision 8)', () => {
  it('hidden before split and after assemble', () => {
    for (const k of ['cloud', 'project', 'hologram', 'planning', 'assembled', 'finish'] as const) expect(panelOf({ k } as never, 0.5, S([T(1, 'queued')]))).toBeNull();
    expect(panelOf({ k: 'finalReview', fix: false }, 0.5, S([T(1, 'done')]))).toBeNull();
    expect(panelOf({ k: 'ready' }, 0.5, S([T(1, 'done')]))).toBeNull();
  });
  it('split: cells appear one by one, all holo', () => {
    const c = panelOf({ k: 'split', n: 4 }, 0.5, S([T(1, 'queued'), T(2, 'queued'), T(3, 'queued'), T(4, 'queued')]))!;
    expect(c.map((x) => x.present)).toEqual([true, true, false, false]);
    expect(c.every((x) => x.look === 'holo' && !x.active)).toBe(true);
  });
  it('build: done tasks final, the scene task active, others holo', () => {
    const st = S([T(1, 'done'), T(2, 'review'), T(3, 'queued')]);
    const c = panelOf({ k: 'review', task: 2 }, 0.3, st)!;
    expect(c.map((x) => [x.i, x.look, x.active, x.present])).toEqual([[1, 'final', false, true], [2, 'holo', true, true], [3, 'holo', false, true]]);
    expect(panelOf({ k: 'taskDone', task: 2 }, 0.8, st)![1]).toMatchObject({ look: 'final', active: true });
  });
  it('assemble: cells empty in order as parts fly in', () => {
    const c = panelOf({ k: 'assemble', n: 3 }, 0.5, S([T(1, 'done'), T(2, 'done'), T(3, 'done')], 'assembled'))!;
    expect(c.map((x) => x.present)).toEqual([false, true, true]);
  });
  it('one cell per task even when tasks share a part (n = 1 and n = 20)', () => {
    expect(panelOf({ k: 'grid' }, 1, S([T(1, 'queued')]))).toHaveLength(1);
    expect(panelOf({ k: 'grid' }, 1, S(Array.from({ length: 20 }, (_, i) => T(i + 1, 'queued'))))).toHaveLength(20);
  });
  it('parallel tasks: every lane cell is current (spec §6)', () => {
    const st = S([T(1, 'done'), T(2, 'implement'), T(3, 'review'), T(4, 'queued')]);
    const c = panelOf({ k: 'polish', task: 2 }, 0.3, st)!;
    expect(c.map((x) => [x.i, x.active])).toEqual([[1, false], [2, true], [3, true], [4, false]]);
  });
  it('parallel tasks beyond the pad cap are still current on the panel', () => {
    const st = S([1, 2, 3, 4, 5].map((i) => T(i, 'implement')));
    expect(panelOf({ k: 'polish', task: 1 }, 0.3, st)!.every((x) => x.active)).toBe(true);
  });
});
