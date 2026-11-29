import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { poseOf, waitingOf, engineerModeOf, drawK, STILL_K, SPIN, makeStage, armMount, ARM_SCALE, ARM_BASE_R, TIP_LIGHT } from '../src/three/director.ts';
import { EMISSIVE } from '../src/three/look.ts';
import { solveArm, tipOf } from '../src/three/ik.ts';
import { ARM } from '../src/three/rig.ts';
import { Quality } from '../src/three/quality.ts';
import { TOWER, TOWER_SCALE } from '../src/three/rig.ts';
import { fakeAssets, visibleMeshNames } from './helpers/three-fakes.ts';
import { cloudView } from '../src/three/world.ts';
import { makeArmsCrew } from '../src/three/crew.ts';
import { makeRocket } from '../src/three/actors/rocket.ts';
import type { StageView } from '../src/components/Workflow3D.tsx';
import type { Scene } from '../src/three/stage-queue.ts';
import type { StageState } from '../src/three/stage-script.ts';

describe('poseOf (spec §5)', () => {
  it('cloud / project / hologram / planning', () => {
    expect(poseOf({ k: 'cloud', since: null }, 0.5)).toMatchObject({ rocket: 'none', arms: 'hidden' });
    const p = poseOf({ k: 'project' }, 0.5);
    expect(p).toMatchObject({ rocket: 'holo', beams: true }); expect(p.cloud!.reveal).toBeCloseTo(0.5);
    expect(poseOf({ k: 'hologram' }, 0)).toMatchObject({ rocket: 'holo', cloud: null, beams: false });
  });
  it('review / final review see through: x-ray hologram part (or rocket), white scan band + beams, no ring', () => {
    expect(poseOf({ k: 'review', task: 1 }, 0.3)).toMatchObject({ xray: true, beams: true, look: { part: { i: 1, look: 'holo' } } });
    expect(poseOf({ k: 'finalReview', fix: false }, 0.3)).toMatchObject({ xray: true, beams: true, look: { all: 'holo' } });
    expect(poseOf({ k: 'finalReview', fix: true }, 0.3)).toMatchObject({ xray: false, look: { all: 'final' } });
    expect(poseOf({ k: 'fix', task: 1 }, 0.3).xray).toBe(false);
    expect(poseOf({ k: 'taskDone', task: 1 }, 0.3).xray).toBe(false);
  });
});

describe('hero poses (spec §3)', () => {
  it('build scenes put only the task part on the pad, spinning', () => {
    for (const s of [{ k: 'weld', task: 2, layer: 'clay' }, { k: 'polish', task: 2 }, { k: 'review', task: 2 }, { k: 'fix', task: 2 }] as const) {
      expect(poseOf(s, 0.4)).toMatchObject({ layout: 'single', partAt: { i: 2, where: 'center' }, spin: SPIN });
    }
  });
  it('weld layers: two looks split at the weld line, arms welding', () => {
    const p = poseOf({ k: 'weld', task: 2, layer: 'rough' }, 0.25);
    expect(p.look.part).toEqual({ i: 2, look: 'clay', clip: { below: 'rough', y01: 0.25 } });
    expect(p.arms).toBe('weld');
    expect(poseOf({ k: 'weld', task: 2, layer: 'clay' }, 0.1).look.part).toEqual({ i: 2, look: 'holo', clip: { below: 'clay', y01: 0.1 } });
  });
  it('the not-yet-welded part is the square-grid hologram; no scene uses a triangle wireframe (hero polish 5)', () => {
    const scenes: Scene[] = [{ k: 'cloud', since: null }, { k: 'project' }, { k: 'hologram' }, { k: 'planning' }, { k: 'split', n: 3 }, { k: 'grid' },
      ...(['clay', 'rough', 'final'] as const).map((layer) => ({ k: 'weld', task: 1, layer }) as Scene), { k: 'polish', task: 1 }, { k: 'review', task: 1 }, { k: 'fix', task: 1 },
      { k: 'taskDone', task: 1 }, { k: 'assemble', n: 3 }, { k: 'assembled' }, { k: 'finalReview', fix: false }, { k: 'finalReview', fix: true }, { k: 'finish' }, { k: 'ready' }];
    for (const sc of scenes) for (const k of [0, 0.5, 1]) {
      const p = poseOf(sc, k);
      expect([p.look.all, p.look.part?.look, p.look.part?.clip?.below]).not.toContain('wire');
    }
  });
  it('review blue, fix amber with arms', () => {
    expect(poseOf({ k: 'review', task: 1 }, 0.3).scan!.color).toBe('#60A5FA');
    const f = poseOf({ k: 'fix', task: 1 }, 0.3); expect(f.scan!.color).toBe('#FB923C'); expect(f.arms).toBe('weld');
  });
  it('taskDone: flash, then the part leaves the pad', () => {
    expect(poseOf({ k: 'taskDone', task: 1 }, 0.2)).toMatchObject({ partAt: { i: 1, where: 'center' }, glow: { part: { i: 1 } } });
    expect(poseOf({ k: 'taskDone', task: 1 }, 0.2).glow.part!.s).toBeGreaterThan(1.5);
    expect(poseOf({ k: 'taskDone', task: 1 }, 0.9).partAt).toMatchObject({ where: 'leave' });
  });
  it('grid: empty pad; split / planning / hologram: whole hologram spinning', () => {
    expect(poseOf({ k: 'grid' }, 1).layout).toBe('empty');
    for (const s of [{ k: 'split', n: 3 }, { k: 'planning' }, { k: 'hologram' }] as const) expect(poseOf(s, 0.5)).toMatchObject({ rocket: 'holo', layout: 'home', spin: SPIN });
  });
  it('assemble → final review spin with the aura; finish slows to a stop and raises the tower; ready stands still', () => {
    expect(poseOf({ k: 'assemble', n: 3 }, 0.5)).toMatchObject({ layout: 'assemble', spin: SPIN, glow: { all: 1 } });
    expect(poseOf({ k: 'finalReview', fix: false }, 0.5)).toMatchObject({ spin: SPIN, xray: true, tower: null, rocket: 'assembled', arms: 'hidden', scan: { color: '#4ADE80' } });
    expect(poseOf({ k: 'finalReview', fix: true }, 0.5).arms).toBe('weld');
    expect(poseOf({ k: 'finish' }, 0.5).spin).toBeCloseTo(SPIN * 0.5);
    expect(poseOf({ k: 'finish' }, 0.5).tower!.rise).toBeGreaterThan(0);
    expect(poseOf({ k: 'finish' }, 1).tower).toEqual({ rise: 1, hose: 1, crane: 1 });
    expect(poseOf({ k: 'ready' }, 0.5)).toMatchObject({ spin: 0, flame: 0.3, tower: { rise: 1 }, engineer: 'cheer' });
  });
  it('finish: the tower rises over the whole scene; hose and crane connect in its last third', () => {
    for (const k of [0.25, 0.5, 0.75]) expect(poseOf({ k: 'finish' }, k).tower!.rise).toBeCloseTo(k);
    expect(poseOf({ k: 'finish' }, 0.6).tower).toMatchObject({ hose: 0, crane: 0 });
    const late = poseOf({ k: 'finish' }, 0.85).tower!;
    expect(late.hose).toBeGreaterThan(0); expect(late.hose).toBeLessThan(1); expect(late.crane).toBeCloseTo(late.hose);
  });
  it('the cloud never spins the rocket; nothing before finish shows the tower', () => {
    expect(poseOf({ k: 'cloud', since: null }, 0.5)).toMatchObject({ spin: 0, tower: null, layout: 'empty' });
    for (const s of [{ k: 'project' }, { k: 'weld', task: 1, layer: 'rough' }, { k: 'assembled' }] as const) expect(poseOf(s, 0.5).tower).toBeNull();
  });
});

const ST: StageState = { rootId: 'idea:1', title: 'x', phase: 'build', since: null, n: 2, tasks: [], bounded: false, finalFix: false, wait: null, ask: false, running: true };
const view = (scene: Scene, resting: boolean, over: Partial<StageState> = {}): StageView => ({ state: { ...ST, ...over }, shown: { ...ST, ...over }, playing: { scene, t: 0, k: 0.3, resting }, focused: true });

describe('👋 only when the queue gets there (spec §6)', () => {
  it('waitingOf: state.wait and a resting queue', () => {
    expect(waitingOf(view({ k: 'grid' }, true, { wait: 'ổn chưa?' }))).toBe(true);
    expect(waitingOf(view({ k: 'weld', task: 1, layer: 'clay' }, false, { wait: 'ổn chưa?' }))).toBe(false);
    expect(waitingOf(view({ k: 'grid' }, true))).toBe(false);
  });
  it('engineerModeOf: wait once the focused stage waits, else the pose', () => {
    expect(engineerModeOf(view({ k: 'grid' }, true, { wait: 'ổn chưa?' }))).toBe('wait');
    expect(engineerModeOf(view({ k: 'ready' }, false, { wait: 'ổn chưa?' }))).toBe('cheer');
    expect(engineerModeOf(view({ k: 'grid' }, true, { ask: true }))).toBe('wait');
  });
  it('chat mode cloud view follows setEngineer', () => {
    expect(engineerModeOf(cloudView({ running: true, wait: true }))).toBe('wait');
    expect(engineerModeOf(cloudView({ running: true, wait: false }))).toBe('idle');
  });
});

describe('drawK: the k a stage draws (final review #1, #2)', () => {
  const P = (scene: Scene, k: number, resting: boolean) => ({ scene, t: k * 4, k, resting });
  it('one-way scenes resting on the present hold their end pose (finish never restarts every 4 s)', () => {
    for (const k of [0, 0.3, 0.99]) {
      expect(drawK(P({ k: 'finish' }, k, true), false)).toBe(1);
      expect(drawK(P({ k: 'ready' }, k, true), false)).toBe(1);
      expect(drawK(P({ k: 'assembled' }, k, true), false)).toBe(1);
      expect(drawK(P({ k: 'hologram' }, k, true), false)).toBe(1);
    }
    expect(poseOf({ k: 'finish' }, drawK(P({ k: 'finish' }, 0.1, true), false)).tower).toEqual({ rise: 1, hose: 1, crane: 1 });
  });
  it('a finish scene still playing from the queue animates by its k', () => {
    expect(drawK(P({ k: 'finish' }, 0.3, false), false)).toBeCloseTo(0.3);
  });
  it('periodic resting scenes loop by k', () => {
    expect(drawK(P({ k: 'review', task: 1 }, 0.3, true), false)).toBeCloseTo(0.3);
    expect(drawK(P({ k: 'polish', task: 1 }, 0.7, true), false)).toBeCloseTo(0.7);
  });
  it('reduced motion: periodic scenes freeze on one k, one-way scenes on their end', () => {
    for (const k of [0, 0.3, 0.8]) {
      expect(drawK(P({ k: 'review', task: 1 }, k, true), true)).toBe(STILL_K);
      expect(drawK(P({ k: 'polish', task: 1 }, k, true), true)).toBe(STILL_K);
      expect(drawK(P({ k: 'finalReview', fix: false }, k, true), true)).toBe(STILL_K);
      expect(drawK(P({ k: 'finish' }, k, true), true)).toBe(1);
    }
  });
});

describe('makeStage on the pad', () => {
  const ctx = () => ({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), assets: fakeAssets(), quality: new Quality(), still: false, time: 0, stages: 1 }) as never;
  const sv = (scene: Scene, n = 3): StageView => { const cur = 'task' in scene ? scene.task : 1; const state: StageState = { rootId: 'idea:1', title: 'x', phase: 'build', since: null, n, tasks: [1, 2, 3].map((i) => ({ i, unitId: `t${i}`, title: `T${i}`, station: i === cur ? 'implement' : 'queued', active: i === cur, fixRounds: 0 })), bounded: false, finalFix: false, wait: null, ask: false, running: true }; return { state, shown: state, playing: { scene, t: 0, k: 0.5, resting: false }, focused: true }; };
  const part = (n: number) => `tripo_part_${n}`;
  // The fake rocket reuses tower part numbers: look at the tower's own meshes (the pad's parent is the tower root).
  const towerShown = (s: { root: THREE.Object3D }) => visibleMeshNames(s.root.getObjectByName(part(TOWER.pad))!.parent!);
  it('pad always shown, tower body hidden before finish, only the task part visible while welding', () => {
    const weld: Scene = { k: 'weld', task: 2, layer: 'clay' };
    const s = makeStage(ctx(), sv(weld));
    s.update(sv(weld), 0.033);
    const names = towerShown(s);
    expect(names).toContain(part(TOWER.pad));
    expect(names).toContain(part(TOWER.ring));                // the rim is part of the round platform
    expect(names).not.toContain(part(TOWER.tank));            // tower body
    const r = s.padRocket!();
    expect(r.part(2).visible).toBe(true); expect(r.part(1).visible).toBe(false);
  });
  it('the rocket stands on the pad centre (content origin), the pad radius is the scaled platform', () => {
    const s = makeStage(ctx(), sv({ k: 'assembled' }));
    s.update(sv({ k: 'assembled' }), 0.033);
    const r = s.padRocket!();
    expect(r.root.position.x).toBeCloseTo(0); expect(r.root.position.z).toBeCloseTo(0);
    expect(s.padTop!()).toBeCloseTo(0.01 * TOWER_SCALE);      // fake pad: 0.02 box at the origin
    expect(s.padRadius!()).toBeCloseTo((0.2 + 0.02) / 2 * TOWER_SCALE);   // fake platform spans x 0..0.2 (pad, 12, rim)
  });
  it('assemble: only arrived parts plus the one dropping in now; nothing waits beside the pad', () => {
    const s = makeStage(ctx(), sv({ k: 'assemble', n: 3 }));
    s.update(sv({ k: 'assemble', n: 3 }), 0.033);                // k 0.5 of 3 parts: 1 arrived, 2 halfway down, 3 not yet
    const r = s.padRocket!();
    expect([1, 2, 3].map((i) => r.part(i).visible)).toEqual([true, true, false]);
    expect(r.part(1).position.distanceTo(r.homeOf(1))).toBeCloseTo(0); expect(r.part(1).scale.x).toBeCloseTo(1);
    const p2 = r.part(2);
    expect(p2.position.y).toBeGreaterThan(r.homeOf(2).y); expect(p2.position.y).toBeLessThan(r.homeOf(2).y + 0.5);
    expect(p2.scale.x).toBeGreaterThan(0.3); expect(p2.scale.x).toBeLessThan(1);
    for (const i of [1, 2]) expect(Math.abs(r.part(i).position.x)).toBeLessThan(1);
  });
  it('finish raises the tower body; ready stands it fully', () => {
    const s = makeStage(ctx(), sv({ k: 'finish' }));
    s.update(sv({ k: 'finish' }), 0.033);
    expect(towerShown(s)).toContain(part(TOWER.tank));
    s.update(sv({ k: 'ready' }), 0.033);
    expect(towerShown(s)).toContain(part(TOWER.tank));
    s.update(sv({ k: 'weld', task: 1, layer: 'rough' }), 0.033);
    expect(towerShown(s)).not.toContain(part(TOWER.tank));
  });
  it('towerTop: 0 until finish, grows with the rise, full at ready (the hero view frames it)', () => {
    const s = makeStage(ctx(), sv({ k: 'assembled' }));
    s.update(sv({ k: 'assembled' }), 0.033);
    expect(s.towerTop!()).toBe(0);
    s.update(sv({ k: 'ready' }), 0.033);
    const full = s.towerTop!(); expect(full).toBeGreaterThan(0);
    s.update(sv({ k: 'finish' }), 0.033);                         // sv plays k 0.5
    expect(s.towerTop!()).toBeCloseTo(full * 0.5);
  });
  it('welding: the torch lights stay soft (bloom-safe, Task 10)', () => {
    const s = makeStage(ctx(), sv({ k: 'weld', task: 1, layer: 'rough' }));
    for (let i = 0; i < 5; i++) s.update(sv({ k: 'weld', task: 1, layer: 'rough' }), 0.033);
    const lights: THREE.PointLight[] = []; s.root.traverse((o) => { if ((o as THREE.PointLight).isPointLight) lights.push(o as THREE.PointLight); });
    expect(lights.length).toBe(2);
    for (const l of lights) { expect(l.intensity).toBeGreaterThan(0); expect(l.intensity).toBeLessThanOrEqual(TIP_LIGHT.base + TIP_LIGHT.flicker); expect(l.distance).toBe(TIP_LIGHT.distance); }
    expect(TIP_LIGHT.base + TIP_LIGHT.flicker).toBeLessThanOrEqual(0.3);
  });
});

describe('finish slows to a stop and holds the angle it stops at (spec decision 10, Ruling R12)', () => {
  const ctx = () => ({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), assets: fakeAssets(), quality: new Quality(), still: false, time: 0, stages: 1 }) as never;
  const at = (scene: Scene, k: number): StageView => ({ state: { ...ST, phase: 'finish' }, shown: { ...ST, phase: 'finish' }, playing: { scene, t: k * 5, k, resting: false }, focused: true });
  it.each([0, 13, 40])('after %i spinning frames: speed never rises, never above SPIN, reaches 0; ready keeps the final angle', (frames) => {
    const s = makeStage(ctx(), at({ k: 'assembled' }, 0));
    const r = s.padRocket!();
    for (let i = 0; i <= frames; i++) s.update(at({ k: 'assembled' }, 0), 0.05);   // spinning: some arbitrary angle
    let prev = r.root.rotation.y, speed = SPIN;
    for (let i = 1; i <= 150; i++) {                                    // 5 s at 30 fps
      s.update(at({ k: 'finish' }, i / 150), 1 / 30);
      const v = (r.root.rotation.y - prev) * 30; prev = r.root.rotation.y;
      expect(v).toBeGreaterThanOrEqual(-1e-9); expect(v).toBeLessThanOrEqual(SPIN + 1e-9); expect(v).toBeLessThanOrEqual(speed + 1e-9);
      speed = v;
    }
    expect(speed).toBeCloseTo(0, 6);
    for (let i = 0; i < 60; i++) { s.update(at({ k: 'ready' }, i / 60), 1 / 30); expect(r.root.rotation.y).toBeCloseTo(prev, 9); }
  });
  it('a stage opened on ready stands still at its first angle', () => {
    const s = makeStage(ctx(), at({ k: 'ready' }, 1));
    const r = s.padRocket!(); r.root.rotation.y = 1.3;
    for (let i = 0; i < 30; i++) s.update(at({ k: 'ready' }, 1), 1 / 30);
    expect(r.root.rotation.y).toBeCloseTo(1.3, 9);
  });
});

describe('stage: panel follows what has played; reduced motion; chat mode; dispose (final review I1, M7)', () => {
  const ctx = (still = false) => ({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), assets: fakeAssets(), quality: new Quality(), still, time: 0, stages: 1 }) as never;
  const task = (i: number, station: 'implement' | 'review' | 'done' | 'queued', active = false) => ({ i, unitId: `t${i}`, title: `T${i}`, station, active, fixRounds: 0 });
  const stage = (tasks: StageState['tasks']): StageState => ({ ...ST, n: tasks.length, tasks });
  it('I1: replaying review for task 1 while the present already has it done, its thumbnail stays holo / current until taskDone plays', () => {
    const present = stage([task(1, 'done'), task(2, 'implement', true)]);
    const played = stage([task(1, 'review', true), task(2, 'queued')]);
    const at = (scene: Scene, k: number, resting = false): StageView => ({ state: present, shown: played, playing: { scene, t: k, k, resting }, focused: true });
    const s = makeStage(ctx(), at({ k: 'review', task: 1 }, 0.4));
    s.update(at({ k: 'review', task: 1 }, 0.4), 0.033);
    expect(s.panel!()![0]).toMatchObject({ i: 1, look: 'holo', active: true });
    s.update(at({ k: 'taskDone', task: 1 }, 0.2), 0.033);
    expect(s.panel!()![0].look).toBe('holo');
    s.update(at({ k: 'taskDone', task: 1 }, 0.7), 0.033);
    expect(s.panel!()![0].look).toBe('final');
  });
  it('M7: reduced motion — the rocket never spins, the welding arms hold one mid pose, nothing under the stage moves', () => {
    const c = ctx(true) as unknown as { time: number };
    const weld: Scene = { k: 'weld', task: 1, layer: 'rough' };
    const v: StageView = { state: stage([task(1, 'implement', true), task(2, 'queued')]), shown: stage([task(1, 'implement', true), task(2, 'queued')]), playing: { scene: weld, t: 1, k: 0.4, resting: true }, focused: true };
    const s = makeStage(c as never, v);
    const snap = () => { s.root.updateMatrixWorld(true); const out: number[] = []; s.root.traverse((o) => { if (o.visible) out.push(...o.matrixWorld.elements); }); return out; };
    s.update(v, 0.033);
    const first = snap();
    for (let i = 1; i <= 10; i++) { c.time = i * 0.7; s.update(v, 0.05); }
    expect(s.padRocket!().root.rotation.y).toBe(0);
    const after = snap(); expect(after.length).toBe(first.length);
    after.forEach((x, j) => expect(x).toBeCloseTo(first[j], 9));
  });
  it('M7: chat mode (cloudView) — the point cloud stands above the pad, the rocket is hidden, no panel cells', () => {
    const v = cloudView({ running: true, wait: false });
    const s = makeStage(ctx(), v);
    for (let i = 0; i < 3; i++) s.update(v, 0.033);
    const clouds: THREE.Points[] = []; s.root.traverse((o) => { if ((o as THREE.Points).isPoints && o.visible && o.parent === s.padRocket!().root) clouds.push(o as THREE.Points); });
    expect(clouds).toHaveLength(1);
    s.root.updateMatrixWorld(true);
    const padTopWorld = s.padRocket!().root.getWorldPosition(new THREE.Vector3()).y;
    expect(padTopWorld).toBeCloseTo(s.padTop!());
    const box = new THREE.Box3().setFromObject(clouds[0]);
    expect(box.min.y).toBeGreaterThanOrEqual(padTopWorld - 1e-6);
    expect(s.padRocket!().part(1).visible).toBe(false);
    expect(s.panel!()).toBeNull();
  });
  it('M7: dispose() frees the panel rocket\'s materials and every aura, as well as the pad rocket\'s', () => {
    const seen: THREE.Material[] = [];
    const spy = vi.spyOn(THREE.Material.prototype, 'dispose').mockImplementation(function (this: THREE.Material) { seen.push(this); });
    try {
      const isAura = (m: THREE.Material) => (m as THREE.ShaderMaterial).isShaderMaterial && 'strength' in ((m as THREE.ShaderMaterial).uniforms ?? {});
      makeRocket(fakeAssets().model.scene).dispose();               // one rocket's worth, as a yardstick
      const one = new Set(seen).size, oneAura = new Set(seen.filter(isAura)).size;
      expect(oneAura).toBeGreaterThan(0);
      seen.length = 0;
      const v: StageView = { state: stage([task(1, 'done'), task(2, 'implement', true)]), shown: stage([task(1, 'done'), task(2, 'implement', true)]), playing: { scene: { k: 'weld', task: 2, layer: 'clay' }, t: 0, k: 0.5, resting: false }, focused: true };
      const s = makeStage(ctx(), v); s.update(v, 0.033);
      expect(s.panel!()).not.toBeNull();
      const padMats = new Set<THREE.Material>(); s.padRocket!().root.traverse((o) => { const m = (o as THREE.Mesh).material; if (m) ([] as THREE.Material[]).concat(m).forEach((x) => padMats.add(x)); });
      s.dispose();
      const freed = new Set(seen);
      expect(new Set(seen.filter(isAura)).size).toBe(2 * oneAura);    // pad rocket's auras + the panel rocket's
      expect(freed.size).toBeGreaterThanOrEqual(2 * one);              // both rockets' tracked materials
      for (const m of padMats) expect(freed.has(m)).toBe(true);
    } finally { spy.mockRestore(); }
  });
});

describe('robot arms stand on the ground just outside the pad rim (hero polish 3)', () => {
  const PAD_R = 0.664, PAD_TOP = 0.197;                                // the real platform (measured in the browser)
  it.each([-1, 1] as const)('side %i: base on the floor outside the rim, behind the rocket, facing the pad centre', (side) => {
    const m = armMount(side);
    expect(Math.sign(m.joint.x)).toBe(side); expect(m.joint.z).toBeLessThan(0);
    const r = Math.hypot(m.joint.x, m.joint.z);
    expect(r - ARM_BASE_R).toBeGreaterThan(PAD_R);                     // the whole base block clears the platform
    expect(r - ARM_BASE_R).toBeLessThan(PAD_R + 0.05);                 // … just outside it
    const fx = Math.cos(m.yaw), fz = -Math.sin(m.yaw);
    expect(fx * -m.joint.x + fz * -m.joint.z).toBeCloseTo(r, 6);
  });
  it.each([-1, 1] as const)('side %i: from the ground, the torch reaches the surface of a widest part across the reach band (foot → 0.5 above the pad)', (side) => {
    const m = armMount(side);
    const root = new THREE.Object3D(); root.position.set(m.root.x, 0, m.root.z); root.rotation.y = m.yaw; root.scale.setScalar(ARM_SCALE); root.updateMatrixWorld(true);
    expect(root.localToWorld(new THREE.Vector3(...ARM.joints.base)).setY(0).distanceTo(new THREE.Vector3(m.joint.x, 0, m.joint.z))).toBeLessThan(1e-9);
    const u = new THREE.Vector2(m.joint.x, m.joint.z).normalize();
    for (const y of [PAD_TOP + 0.12, PAD_TOP + 0.3, PAD_TOP + 0.5]) for (const dx of [-0.05, 0, 0.05]) {
      const target = new THREE.Vector3(u.x * 0.31 - u.y * dx, y, u.y * 0.31 + u.x * dx);
      const l = root.worldToLocal(target.clone());
      const tip = root.localToWorld(new THREE.Vector3(...tipOf(solveArm([l.x, l.y, l.z]))));
      expect(tip.distanceTo(target)).toBeLessThan(0.01);
    }
  });
  it('in the stage the arm roots stand on the floor (content y 0), not on the pad top', () => {
    const ctx = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), assets: fakeAssets(), quality: new Quality(), still: false, time: 0, stages: 1 } as never;
    const weld: Scene = { k: 'weld', task: 1, layer: 'rough' };
    const v: StageView = { state: ST, shown: ST, playing: { scene: weld, t: 0, k: 0.5, resting: false }, focused: true };
    const s = makeStage(ctx, v); s.update(v, 0.033);
    const arms = s.root.getObjectsByProperty('name', 'arm');
    expect(arms).toHaveLength(2);
    expect(s.padTop!()).toBeGreaterThan(0);
    for (const a of arms) { expect(a.visible).toBe(true); expect(a.position.y).toBe(0); expect(a.scale.x).toBeCloseTo(ARM_SCALE); }
  });
});

describe('hazy-lit materials: emissive per role, the item on the pad brightest (hero polish 7)', () => {
  const ctx = () => ({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), assets: fakeAssets(), quality: new Quality(), still: false, time: 0, stages: 1 }) as never;
  const at = (scene: Scene): StageView => ({ state: { ...ST, n: 3 }, shown: { ...ST, n: 3 }, playing: { scene, t: 0, k: 0.5, resting: false }, focused: true });
  const lit = (o: THREE.Object3D) => { const out: THREE.MeshStandardMaterial[] = []; o.traverse((x) => { const m = (x as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined; if (m?.isMeshStandardMaterial) out.push(m); }); return out; };
  it('roles: rocket ≈ 0.3, pad ≈ 0.15, arms ≈ 0.1; the item ≈ 0.6 > rocket', () => {
    expect(EMISSIVE.rocket).toBeCloseTo(0.3, 1); expect(EMISSIVE.pad).toBeCloseTo(0.15, 2); expect(EMISSIVE.arm).toBeCloseTo(0.1, 2);
    expect(EMISSIVE.item).toBeGreaterThan(EMISSIVE.rocket); expect(EMISSIVE.item).toBeCloseTo(0.6, 1);
  });
  it('assembled: every final part glows at the rocket level from its own colour; pad and arms at theirs; templates untouched', () => {
    const assets = fakeAssets();
    const tpl = new Set<THREE.Material>(); for (const g of [assets.model.scene, assets.tower.scene, assets.crew.scene]) g.traverse((o) => { if ((o as THREE.Mesh).isMesh) tpl.add((o as THREE.Mesh).material as THREE.Material); });
    const s = makeStage({ ...(ctx() as object), assets } as never, at({ k: 'assembled' })); s.update(at({ k: 'assembled' }), 0.033);
    const finals = lit(s.padRocket!().root);
    expect(finals.length).toBeGreaterThan(0);
    for (const m of finals) { expect(m.emissiveIntensity).toBeCloseTo(EMISSIVE.rocket); expect(m.emissive.getHex()).not.toBe(0); }
    const pad = s.root.getObjectByName(`tripo_part_${TOWER.pad}`)!.parent!;
    const padMats = lit(pad).filter((m) => !finals.includes(m)); expect(padMats.length).toBeGreaterThan(0);
    for (const m of padMats) expect(m.emissiveIntensity).toBeCloseTo(EMISSIVE.pad);
    for (const a of s.root.getObjectsByProperty('name', 'arm')) for (const m of lit(a)) expect(m.emissiveIntensity).toBeCloseTo(EMISSIVE.arm);
    for (const m of tpl) { expect((m as THREE.MeshStandardMaterial).emissiveIntensity).toBe(1); expect((m as THREE.MeshStandardMaterial).emissive.getHex()).toBe(0); }
  });
  it.each([{ k: 'polish', task: 2 }, { k: 'fix', task: 2 }, { k: 'taskDone', task: 2 }, { k: 'weld', task: 2, layer: 'final' }] as Scene[])('$k: the part on the pad is the brightest thing', (scene) => {
    const s = makeStage(ctx(), at(scene)); s.update(at(scene), 0.033);
    const r = s.padRocket!();
    const shown = lit(r.part(2)).filter((m) => (m as THREE.Material).visible !== false);
    expect(shown.length).toBeGreaterThan(0);
    for (const m of shown) expect(m.emissiveIntensity).toBeCloseTo(EMISSIVE.item);
    s.update(at({ k: 'assembled' }), 0.033);
    for (const m of lit(r.part(2))) expect(m.emissiveIntensity).toBeCloseTo(EMISSIVE.rocket);
  });
});

describe('arms crew per-arm work (parallel tasks §4.2)', () => {
  it('per: arm with null rests, the other welds its own part', () => {
    const content = new THREE.Group();
    const sparks = { emit: vi.fn(), step: vi.fn(), points: new THREE.Points(), dispose: vi.fn() };
    const crew = makeArmsCrew(content, fakeAssets().crew.scene, sparks as never);
    const pose = poseOf({ k: 'polish', task: 1 }, 0.3);
    const w = { lb: new THREE.Box3(new THREE.Vector3(0.2, 0.1, -0.1), new THREE.Vector3(0.4, 0.5, 0.1)), c: new THREE.Vector3(0.3, 0.3, 0), half: 0.1 };
    crew.update({ pose, lb: w.lb, c: w.c, half: w.half, t: 1, still: false, idle: false, waiting: false, sceneKey: 'polish/1', per: [null, w] });
    const lights: THREE.PointLight[] = []; content.traverse((o) => { if ((o as THREE.PointLight).isPointLight) lights.push(o as THREE.PointLight); });
    expect(lights[0].intensity).toBe(0);                 // resting arm: no torch
    expect(lights[1].intensity).toBeGreaterThan(0);      // welding arm
  });
});
