import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { makeStage } from '../src/three/director.ts';
import { Quality } from '../src/three/quality.ts';
import { GUNDAM } from '../src/three/rig.ts';
import { HERO_PROFILE } from '../src/three/heroes.ts';
import { fakeAssets, visibleMeshNames } from './helpers/three-fakes.ts';
import type { StageView } from '../src/components/Workflow3D.tsx';
import type { Scene } from '../src/three/stage-queue.ts';
import type { StageState } from '../src/three/stage-script.ts';

const ST: StageState = { rootId: 'idea:1', title: 'x', phase: 'build', since: null, n: 3, tasks: [{ i: 1, station: 'done' }, { i: 2, station: 'implement' }, { i: 3, station: 'queued' }] as StageState['tasks'], bounded: false, finalFix: false, wait: null, ask: false, running: true };
const at = (scene: Scene, k = 0.4): StageView => ({ state: ST, shown: ST, playing: { scene, t: 0, k, resting: false }, focused: true });
const ctx = (still = false) => ({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), assets: fakeAssets('gundam'), hero: 'gundam', quality: new Quality(), still, time: 0, stages: 1 }) as never;
const step = (s: ReturnType<typeof makeStage>, v: StageView, n = 30) => { for (let i = 0; i < n; i++) s.update(v, 1 / 30); };

describe('gundam stage (spec §5, §6)', () => {
  it('no robot arms; four drones; the whole Gundam stands while one task is built', () => {
    const s = makeStage(ctx(), at({ k: 'weld', task: 2, layer: 'rough' })); step(s, at({ k: 'weld', task: 2, layer: 'rough' }));
    expect(s.root.getObjectByName('arm')).toBeUndefined();
    expect(s.crew!()!.drones).toHaveLength(4);
    const names = visibleMeshNames(s.root);
    for (const n of [5, 6, 9, 3, 19, 2]) expect(names).toContain(`tripo_part_${n}`);
  });
  it('drones leave their clamps to work, and come back on review', () => {
    const s = makeStage(ctx(), at({ k: 'grid' })); step(s, at({ k: 'grid' }));
    const c = s.crew!()!; const perched = c.drones.map((d) => d.position.clone());
    step(s, at({ k: 'weld', task: 2, layer: 'rough' }), 45);
    c.drones.forEach((d, j) => expect(d.position.distanceTo(perched[j])).toBeGreaterThan(0.05));
    step(s, at({ k: 'review', task: 2 }), 60);
    c.drones.forEach((d, j) => expect(d.position.distanceTo(perched[j])).toBeLessThan(1e-3));
    const again = c.drones.map((d) => d.position.clone()); step(s, at({ k: 'review', task: 2 }), 5);
    c.drones.forEach((d, j) => expect(d.position.distanceTo(again[j])).toBeLessThan(1e-6));   // parked: not moving
  });
  it('drones also work on the whole hero in the final review fix (spec §5)', () => {
    const s = makeStage(ctx(), at({ k: 'assembled' })); step(s, at({ k: 'assembled' }));
    const c = s.crew!()!; const perched = c.drones.map((d) => d.position.clone());
    step(s, at({ k: 'finalReview', fix: true } as Scene), 45);
    c.drones.forEach((d, j) => expect(d.position.distanceTo(perched[j])).toBeGreaterThan(0.05));
  });
  it('idle mid-work: drones hold where they were', () => {
    const v = at({ k: 'weld', task: 2, layer: 'rough' }), s = makeStage(ctx(), v); step(s, v, 45);
    const c = s.crew!()!; const was = c.drones.map((d) => d.position.clone());
    const idle: StageView = { ...v, state: { ...ST, running: false }, playing: { ...v.playing, resting: true } };
    step(s, idle, 5);
    c.drones.forEach((d, j) => expect(d.position.distanceTo(was[j])).toBeLessThan(1e-6));
  });
  it('turns during review, then eases back to the home angle', () => {
    const s = makeStage(ctx(), at({ k: 'review', task: 2 })); step(s, at({ k: 'review', task: 2 }), 30);
    const hero = s.padRocket!().root; expect(Math.abs(hero.rotation.y)).toBeGreaterThan(0.05);
    step(s, at({ k: 'fix', task: 2 }), 120);
    const r = hero.rotation.y, home = Math.round(r / (Math.PI * 2)) * Math.PI * 2; expect(Math.abs(r - home)).toBeLessThan(0.01);
  });
  it('ready: hovers above the pad with flames, no tower; lift() reports it for framing', () => {
    const s = makeStage(ctx(), at({ k: 'ready' }, 1)); step(s, at({ k: 'ready' }, 1));
    expect(s.padRocket!().root.position.y - s.padTop!()).toBeGreaterThan(GUNDAM.hoverH * 0.8);
    expect(s.towerTop!()).toBe(0); expect(s.lift!()).toBeCloseTo(GUNDAM.hoverH, 2);
  });
  it('ready: each foot flame column reaches down most of the hover gap (final review I1)', () => {
    const s = makeStage(ctx(), at({ k: 'ready' }, 1)); step(s, at({ k: 'ready' }, 1));
    const cones: THREE.Mesh[] = []; s.padRocket!().root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.visible && m.geometry instanceof THREE.ConeGeometry) cones.push(m); });
    for (const side of [-1, 1]) {
      const col = cones.filter((c) => Math.sign(c.position.x) === side || Math.sign(c.position.z) === side).map((c) => c.scale.y);
      expect(Math.max(...col)).toBeGreaterThanOrEqual(0.8 * GUNDAM.hoverH);
    }
  });
  const beamPos = (s: ReturnType<typeof makeStage>) => { const out: number[][] = []; s.root.traverse((o) => { if ((o as THREE.LineSegments).isLineSegments) out.push([...((o as THREE.LineSegments).geometry.getAttribute('position').array as Float32Array)]); }); return out; };
  it('idle or 👋 mid-work: drones and their work beams hold still', () => {
    const v = at({ k: 'polish', task: 2 });
    for (const frozen of [{ ...v, state: { ...ST, running: false }, playing: { ...v.playing, resting: true } }, { ...v, state: { ...ST, wait: 'ok?' }, shown: { ...ST, wait: 'ok?' }, playing: { ...v.playing, resting: true } }] as StageView[]) {
      const s = makeStage(ctx(), v); step(s, v, 45);
      step(s, frozen, 1); const was = beamPos(s), c = s.crew!()!, at0 = c.drones.map((d) => d.position.clone());
      step(s, frozen, 10);
      expect(beamPos(s)).toEqual(was);
      c.drones.forEach((d, j) => expect(d.position.distanceTo(at0[j])).toBeLessThan(1e-6));
    }
  });
  it('still: no spin, drones fixed, hover without bob', () => {
    const s = makeStage(ctx(true), at({ k: 'review', task: 2 })); step(s, at({ k: 'review', task: 2 }), 10);
    expect(s.padRocket!().root.rotation.y).toBe(0);
    const r = makeStage(ctx(true), at({ k: 'ready' }, 1)); step(r, at({ k: 'ready' }, 1), 2);
    const y = r.padRocket!().root.position.y; step(r, at({ k: 'ready' }, 1), 5); expect(r.padRocket!().root.position.y).toBe(y);
  });
});

describe('destiny stage smoke (spec §5)', () => {
  const dctx = () => ({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), assets: fakeAssets('destiny'), hero: 'destiny', quality: new Quality(), still: false, time: 0, stages: 1 }) as never;
  it('runs weld → review → ready without throwing: four drones, hovering at its own hoverH', () => {
    const s = makeStage(dctx(), at({ k: 'weld', task: 2, layer: 'rough' }));
    for (const v of [at({ k: 'weld', task: 2, layer: 'rough' }), at({ k: 'review', task: 2 }), at({ k: 'ready' }, 1)]) expect(() => step(s, v)).not.toThrow();
    expect(s.crew!()!.drones).toHaveLength(4); expect(s.root.getObjectByName('arm')).toBeUndefined();
    expect(s.lift!()).toBeCloseTo(HERO_PROFILE.destiny.hoverH, 2);
  });
});

describe('spec / plan phases before any task exists (n = 0)', () => {
  // More groups than the rocket's 14: every part of an in-place hero must be the hologram, none rendered final.
  const tall = () => { const g = new THREE.Group(); for (let n = 0; n < 20; n++) { const m = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.04, 0.1, 8, 8, 8), new THREE.MeshStandardMaterial()); m.name = `tripo_part_${n}`; m.position.set((n % 2 ? 1 : -1) * 0.05, 0.02 + n * 0.045, 0); g.add(m); } g.updateMatrixWorld(true); return g; };
  const NOTASK: StageState = { ...ST, phase: 'hologram', n: 0, tasks: [] };
  for (const scene of [{ k: 'hologram' }, { k: 'planning' }] as Scene[]) it(`${scene.k}: all ${20} parts are hologram`, () => {
    const assets = fakeAssets('gundam'); (assets.model as { scene: THREE.Object3D }).scene = tall();
    const v: StageView = { state: NOTASK, shown: NOTASK, playing: { scene, t: 0, k: 0.5, resting: true }, focused: true };
    const s = makeStage({ ...(ctx() as object), assets } as never, v); step(s, v, 3);
    const looks = new Set<string>(); s.padRocket!().root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.userData.look) { let on = true; for (let p: THREE.Object3D | null = m; p && p !== s.root; p = p.parent) on &&= p.visible; if (on) looks.add(m.userData.look); } });
    expect([...looks]).toEqual(['holo']);
  });
});
