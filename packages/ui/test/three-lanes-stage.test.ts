// packages/ui/test/three-lanes-stage.test.ts
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { SPIN, dedupeByChunk, lanePoses, makeStage, poseOf } from '../src/three/director.ts';
import { Quality } from '../src/three/quality.ts';
import { fakeAssets } from './helpers/three-fakes.ts';
import type { StageView } from '../src/components/Workflow3D.tsx';
import type { Scene } from '../src/three/stage-queue.ts';
import type { StageState, TaskView } from '../src/three/stage-script.ts';

const T = (i: number, station: TaskView['station']): TaskView => ({ i, unitId: `t${i}`, title: `T${i}`, station, active: station !== 'done' && station !== 'queued', fixRounds: 0 });
const S = (tasks: TaskView[]): StageState => ({ rootId: 'idea:1', title: 'x', phase: 'build', since: null, n: tasks.length, tasks, bounded: false, finalFix: false, wait: null, ask: false, running: true });
const at = (scene: Scene, st: StageState, k = 0.4): StageView => ({ state: st, shown: st, playing: { scene, t: 0, k, resting: false }, focused: true });
const ctx = (hero = 'rocket') => ({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), assets: fakeAssets(hero as never), hero, quality: new Quality(), still: false, time: 0, stages: 1 }) as never;
const step = (s: ReturnType<typeof makeStage>, v: StageView, n = 60) => { for (let i = 0; i < n; i++) s.update(v, 1 / 30); };
const TWO = S([T(1, 'implement'), T(2, 'implement'), T(3, 'queued')]);
const L = (i: number, station: 'implement' | 'review' | 'fix', primary = false) => ({ i, station, primary });

describe('lanePoses (pure)', () => {
  it('the primary plays its scene; the others rest by station', () => {
    const lp = lanePoses({ k: 'weld', task: 1, layer: 'rough' }, 0.25, [L(1, 'implement', true), L(2, 'review'), L(3, 'fix')]);
    expect(lp[0]).toMatchObject({ i: 1, look: 'clay', clip: { below: 'rough', y01: 0.25 }, station: 'implement', leave: null });
    expect(lp[1]).toMatchObject({ i: 2, look: 'holo', station: 'review', scan: { color: '#60A5FA' } });
    expect(lp[2]).toMatchObject({ i: 3, look: 'final', station: 'fix', scan: { y01: 0.6, color: '#FB923C' }, glow: 1 });
  });
  it('taskDone: flash, then the primary leaves and needs no arms', () => {
    expect(lanePoses({ k: 'taskDone', task: 1 }, 0.3, [L(1, 'review', true), L(2, 'implement')])[0]).toMatchObject({ station: 'done', leave: null });
    expect(lanePoses({ k: 'taskDone', task: 1 }, 0.8, [L(1, 'review', true), L(2, 'implement')])[0].leave).toBeCloseTo(0.5);
  });
  it('poseOf: lanes layout only with ≥2 lanes; one lane is the old single pose', () => {
    expect(poseOf({ k: 'polish', task: 1 }, 0.3, 0, 'rocket', undefined, [L(1, 'implement', true)])).toMatchObject({ layout: 'single', lanes: null });
    const p = poseOf({ k: 'polish', task: 1 }, 0.3, 0, 'rocket', undefined, [L(1, 'implement', true), L(2, 'review')]);
    expect(p).toMatchObject({ layout: 'lanes', spin: SPIN, arms: 'weld', beams: true, xray: true });
    expect(p.lanes!.map((l) => l.i)).toEqual([1, 2]);
    expect(poseOf({ k: 'review', task: 1 }, 0.3, 0, 'rocket', undefined, [L(1, 'review', true), L(2, 'review')]).arms).toBe('rest');
  });
  it('Review Focus 4: tasks sharing a chunk show once, the primary wins', () => {
    expect(dedupeByChunk([L(1, 'implement'), L(15, 'review', true)], (i) => ((i - 1) % 14) + 1)).toEqual([L(15, 'review', true)]);
  });
});

describe('rocket stage with parallel tasks (spec §4)', () => {
  it('two lanes: both parts on the pad, left and right, inside the pad; the third hidden', () => {
    const v = at({ k: 'polish', task: 1 }, TWO), s = makeStage(ctx(), v); step(s, v);
    const r = s.padRocket!();
    expect([1, 2, 3].map((i) => r.part(i).visible)).toEqual([true, true, false]);
    expect(r.part(1).position.x).toBeLessThan(0); expect(r.part(2).position.x).toBeGreaterThan(0);
    for (const i of [1, 2]) expect(Math.abs(r.part(i).position.x)).toBeLessThanOrEqual(s.padRadius!() + 1e-6);
  });
  it('Review Focus 2: each part spins on its own axis; the rocket root stays home', () => {
    const v = at({ k: 'polish', task: 1 }, TWO), s = makeStage(ctx(), v); step(s, v);
    const r = s.padRocket!();
    expect(Math.abs(r.root.rotation.y)).toBeLessThan(0.01);
    expect(Math.abs(r.part(1).rotation.y)).toBeGreaterThan(0.1);
  });
  it('Review Focus 3: back to one lane / home, part angles return home', () => {
    const v = at({ k: 'polish', task: 1 }, TWO), s = makeStage(ctx(), v); step(s, v);
    const done = S([T(1, 'done'), T(2, 'done'), T(3, 'done')]);
    step(s, at({ k: 'assembled' }, { ...done, phase: 'assembled' }), 120);
    const r = s.padRocket!();
    for (const i of [1, 2]) { const a = r.part(i).rotation.y, home = Math.round(a / (Math.PI * 2)) * Math.PI * 2; expect(Math.abs(a - home)).toBeLessThan(0.01); }
  });
  it('one lane: unchanged single layout on the pad centre', () => {
    const one = S([T(1, 'implement'), T(2, 'queued'), T(3, 'queued')]);
    const v = at({ k: 'polish', task: 1 }, one), s = makeStage(ctx(), v); step(s, v);
    const r = s.padRocket!();
    expect(r.part(1).position.x).toBeCloseTo(0); expect(r.part(2).visible).toBe(false);
  });
  it('a fix lane beside an implement lane: an amber ring on the fix part', () => {
    const st = S([T(1, 'implement'), T(2, 'fix'), T(3, 'queued')]);
    const v = at({ k: 'polish', task: 1 }, st), s = makeStage(ctx(), v); step(s, v);
    // Amber scan rings only (the pad has decorative rings of its own).
    const amber = (m: THREE.Mesh) => `#${((m.material as THREE.MeshBasicMaterial).color?.getHexString() ?? '')}`.toUpperCase() === '#FB923C';
    const rings: THREE.Mesh[] = []; s.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.visible && m.geometry instanceof THREE.TorusGeometry && amber(m)) rings.push(m); });
    expect(rings).toHaveLength(1);
    expect(rings[0].position.x).toBeGreaterThan(0);
  });
});

describe('in-place hero with parallel tasks (spec §5)', () => {
  const MIXED = S([T(1, 'implement'), T(2, 'review'), T(3, 'queued')]);
  const REVIEWS = S([T(1, 'review'), T(2, 'review'), T(3, 'queued')]);
  it('pose: home layout, lanes listed, spin only when every lane is review', () => {
    const mixed = poseOf({ k: 'polish', task: 1 }, 0.3, 0, 'gundam', new Set(), [L(1, 'implement', true), L(2, 'review')]);
    expect(mixed).toMatchObject({ layout: 'home', spin: 0, crew: 'work', xray: true });
    expect(mixed.lanes!.map((l) => l.i)).toEqual([1, 2]);
    expect(poseOf({ k: 'review', task: 1 }, 0.3, 0, 'gundam', new Set(), [L(1, 'review', true), L(2, 'review')])).toMatchObject({ spin: SPIN, crew: 'perch' });
  });
  for (const hero of ['gundam', 'destiny']) {
    it(`${hero}: mixed lanes — the hero stands still, the implement lane's drones work, the review lane's stay perched`, () => {
      const v = at({ k: 'polish', task: 1 }, MIXED), s = makeStage(ctx(hero), v);
      const c = s.crew!()!; const perched = c.drones.map((d) => d.position.clone());
      step(s, v, 90);
      expect(Math.abs(s.padRocket!().root.rotation.y)).toBeLessThan(0.01);
      for (const j of [0, 1]) expect(c.drones[j].position.distanceTo(perched[j])).toBeGreaterThan(0.05);   // lane 1 (primary): 2 drones
      for (const j of [2, 3]) expect(c.drones[j].position.distanceTo(perched[j])).toBeLessThan(1e-3);      // lane 2 review: perched
    });
    it(`${hero}: every lane in review — the hero turns`, () => {
      const v = at({ k: 'review', task: 1 }, REVIEWS), s = makeStage(ctx(hero), v); step(s, v, 30);
      expect(Math.abs(s.padRocket!().root.rotation.y)).toBeGreaterThan(0.05);
    });
  }
});

describe('in-place lanes: beams from each lane own drones (spec §5, final review 1)', () => {
  // Drone beam lines (720 floats = 120 beams × 2 points); beam i leaves eye i % 4 = drone i % 4. Warm (work) beams have r > g at the eye.
  const lines = (s: ReturnType<typeof makeStage>) => {
    const out: { warm: boolean; pos: ArrayLike<number> }[] = [];
    s.root.traverse((o) => {
      const l = o as THREE.LineSegments; if (!l.isLineSegments || !l.visible) return;
      const pos = l.geometry.getAttribute('position').array, col = l.geometry.getAttribute('color')?.array;
      if (pos.length === 720 && col) out.push({ warm: col[0] > col[1], pos });
    });
    return out;
  };
  const len = (pos: ArrayLike<number>, i: number) => Math.hypot(pos[i * 6 + 3] - pos[i * 6], pos[i * 6 + 4] - pos[i * 6 + 1], pos[i * 6 + 5] - pos[i * 6 + 2]);
  const of = (drones: number[]) => Array.from({ length: 120 }, (_, i) => i).filter((i) => drones.includes(i % 4));
  it('gundam, mixed lanes: warm beams only from the implement lane drones, review beams only from the review lane drones', () => {
    const v = at({ k: 'polish', task: 1 }, S([T(1, 'implement'), T(2, 'review'), T(3, 'queued')])), s = makeStage(ctx('gundam'), v); step(s, v, 30);
    const ls = lines(s), warm = ls.find((l) => l.warm)!, review = ls.find((l) => !l.warm)!;
    expect(warm).toBeTruthy(); expect(review).toBeTruthy();
    for (const i of of([2, 3])) expect(len(warm.pos, i)).toBeLessThan(1e-6);    // perched review-lane drones: no warm beam
    for (const i of of([0, 1])) expect(len(warm.pos, i)).toBeGreaterThan(0.01);
    for (const i of of([0, 1])) expect(len(review.pos, i)).toBeLessThan(1e-6);  // implement-lane drones: no review beam
    for (const i of of([2, 3])) expect(len(review.pos, i)).toBeGreaterThan(0.01);
  });
});
