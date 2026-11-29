import { describe, it, expect } from 'vitest';
import { MAX_LANES, armLanes, beamLane, droneLanes, inProgress, laneScale, laneXs, lanesOf } from '../src/three/lanes.ts';
import type { StageState, TaskView } from '../src/three/stage-script.ts';

const T = (i: number, station: TaskView['station'], active = false): TaskView => ({ i, unitId: `t${i}`, title: `T${i}`, station, active, fixRounds: 0 });
const S = (tasks: TaskView[]): StageState => ({ rootId: 'idea:1', title: 'x', phase: 'build', since: null, n: tasks.length, tasks, bounded: false, finalFix: false, wait: null, ask: false, running: true });
// Sprint 6: G0, G1 done; G2, G3, G4 implementing; G5, G6 queued.
const SPRINT6 = S([T(1, 'done'), T(2, 'done'), T(3, 'implement', true), T(4, 'implement', true), T(5, 'implement', true), T(6, 'queued'), T(7, 'queued')]);

describe('lanesOf (spec §3.1)', () => {
  it('one task in progress: just the scene task', () => {
    expect(lanesOf({ k: 'polish', task: 2 }, S([T(1, 'done'), T(2, 'implement', true), T(3, 'queued')]))).toEqual([{ i: 2, station: 'implement', primary: true }]);
  });
  it('Sprint 6: the scene task + the other implementing tasks, by number', () => {
    expect(lanesOf({ k: 'polish', task: 3 }, SPRINT6)).toEqual([
      { i: 3, station: 'implement', primary: true }, { i: 4, station: 'implement', primary: false }, { i: 5, station: 'implement', primary: false }]);
  });
  it('the primary station follows the scene, not the state', () => {
    const st = S([T(1, 'implement'), T(2, 'review')]);
    expect(lanesOf({ k: 'weld', task: 1, layer: 'clay' }, st)[0]).toEqual({ i: 1, station: 'implement', primary: true });
    expect(lanesOf({ k: 'review', task: 1 }, st)).toEqual([{ i: 1, station: 'review', primary: true }, { i: 2, station: 'review', primary: false }]);
    expect(lanesOf({ k: 'fix', task: 2 }, st)[1]).toEqual({ i: 2, station: 'fix', primary: true });
    expect(lanesOf({ k: 'taskDone', task: 2 }, st)[1]).toEqual({ i: 2, station: 'review', primary: true });
  });
  it('Review Focus 1: lanes come from stations, not `active` (a queued scene clears active on the others)', () => {
    const playing = S([T(1, 'implement', false), T(2, 'implement', true)]);   // as reached() leaves it while weld 2 plays
    expect(lanesOf({ k: 'weld', task: 2, layer: 'rough' }, playing).map((l) => l.i)).toEqual([1, 2]);
  });
  it('caps at MAX_LANES keeping the primary and the lowest others', () => {
    const st = S([1, 2, 3, 4, 5].map((i) => T(i, 'implement', true)));
    expect(MAX_LANES).toBe(3);
    expect(lanesOf({ k: 'polish', task: 5 }, st).map((l) => [l.i, l.primary])).toEqual([[1, false], [2, false], [5, true]]);
  });
  it('no lanes outside task scenes', () => {
    for (const sc of [{ k: 'grid' }, { k: 'split', n: 7 }, { k: 'assemble', n: 7 }, { k: 'assembled' }] as const) expect(lanesOf(sc, SPRINT6)).toEqual([]);
  });
  it('inProgress: every task started and not done, uncapped', () => {
    expect(inProgress(S([T(1, 'done'), T(2, 'review'), T(3, 'queued'), T(4, 'fix'), T(5, 'implement'), T(6, 'implement')])))
      .toEqual([{ i: 2, station: 'review' }, { i: 4, station: 'fix' }, { i: 5, station: 'implement' }, { i: 6, station: 'implement' }]);
  });
});

describe('pad layout math (spec §4.1)', () => {
  it('slots: 1 centred, 2 at ±d, 3 at −d, 0, +d — all inside the pad', () => {
    expect(laneXs(1, 0.66)).toEqual([0]);
    const two = laneXs(2, 0.66); expect(two[0]).toBeCloseTo(-two[1]); expect(two[0]).toBeLessThan(0);
    const three = laneXs(3, 0.66); expect(three[1]).toBeCloseTo(0); expect(three[0]).toBeCloseTo(-three[2]);
    for (const n of [2, 3]) for (const x of laneXs(n, 0.66)) expect(Math.abs(x) + 0.66 / n).toBeLessThanOrEqual(0.66 + 1e-9);
  });
  it('scale: never above 1, shrinks a part wider than its slot', () => {
    expect(laneScale(0.1, 2, 0.66)).toBe(1);
    const s = laneScale(0.9, 2, 0.66); expect(s).toBeLessThan(1); expect(0.9 * s).toBeLessThanOrEqual(0.66);
  });
  it('arms: outermost lanes that need arms; review lanes need none; one lane → the nearer arm', () => {
    const xs = laneXs(2, 0.66);
    expect(armLanes([{ station: 'implement' }, { station: 'implement' }], xs)).toEqual([0, 1]);
    expect(armLanes([{ station: 'review' }, { station: 'implement' }], xs)).toEqual([null, 1]);
    expect(armLanes([{ station: 'fix' }, { station: 'review' }], xs)).toEqual([0, null]);
    expect(armLanes([{ station: 'review' }, { station: 'review' }], xs)).toEqual([null, null]);
    const x3 = laneXs(3, 0.66);
    expect(armLanes([{ station: 'implement' }, { station: 'implement' }, { station: 'implement' }], x3)).toEqual([0, 2]);
    expect(armLanes([{ station: 'review' }, { station: 'implement' }, { station: 'review' }], x3)).toEqual([1, null]);   // middle: left arm
    expect(armLanes([{ station: 'done' }, { station: 'implement' }], xs)).toEqual([null, 1]);                           // a leaving part needs none
  });
  it('drones: 1 lane → all four; 2 → 2 + 2; 3 → 2 for the primary + 1 + 1', () => {
    const L = (n: number, p: number) => Array.from({ length: n }, (_, j) => ({ i: j + 1, station: 'implement' as const, primary: j === p }));
    expect(droneLanes(L(1, 0))).toEqual([0, 0, 0, 0]);
    expect(droneLanes(L(2, 1))).toEqual([0, 0, 1, 1]);
    expect(droneLanes(L(3, 2))).toEqual([2, 2, 0, 1]);
    expect(droneLanes(L(3, 0))).toEqual([0, 0, 1, 2]);
  });
  it('beams: eyes split evenly over the review lanes', () => {
    expect([0, 1, 2, 3].map((i) => beamLane(i, 1))).toEqual([0, 0, 0, 0]);
    expect([0, 1, 2, 3, 4, 5].map((i) => beamLane(i, 2))).toEqual([0, 0, 1, 1, 0, 0]);
  });
});
