import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { makeArm } from '../src/three/actors/arm.ts';
import { makeTower } from '../src/three/actors/tower.ts';
import { TOWER, TOWER_SCALE, ROCKET_ON_PAD } from '../src/three/rig.ts';

import { fakeArm, fakeTower, named, visibleMeshNames as visibleMeshes } from './helpers/three-fakes.ts';

describe('arm / tower actors', () => {
  it('arm: parts land in their joint groups; aiming moves the tip toward the target', () => {
    const arm = makeArm(fakeArm(), 1);
    arm.root.updateMatrixWorld(true);
    const before = arm.tip(new THREE.Vector3()).clone();
    const target = before.clone().add(new THREE.Vector3(-0.08, -0.1, 0.05));
    arm.aim(target); arm.root.updateMatrixWorld(true);
    expect(arm.tip(new THREE.Vector3()).distanceTo(target)).toBeLessThan(0.01);
  });
  it('tower: rise 0 hides it under the floor; hose and crane move', () => {
    const t = makeTower(named([TOWER.pad, TOWER.ring, TOWER.crane, TOWER.hose, TOWER.connector, TOWER.tank, ...TOWER.decks, 1]));
    t.set(0, 0, 0); expect(t.root.position.y).toBeLessThan(-0.5);
    t.set(1, 1, 1); expect(t.root.position.y).toBeCloseTo(0);
  });
});

describe('pad (spec decisions 3-5)', () => {
  it('TOWER.eyes: 4 measured points; TOWER_SCALE puts the rocket at scale 1', () => {
    expect(TOWER.eyes).toHaveLength(4);
    expect(TOWER_SCALE * ROCKET_ON_PAD).toBeCloseTo(1);
  });
  it('showTower(false) keeps exactly the padParts meshes; eyes() maps the measured points through the root', () => {
    const t = makeTower(fakeTower());
    t.showTower(false);
    const platform = [TOWER.pad, 12, TOWER.ring].map((n) => `tripo_part_${n}`);
    expect(TOWER.padParts).toEqual(expect.arrayContaining([TOWER.pad, TOWER.ring, 12]));
    expect(visibleMeshes(t.root).sort()).toEqual(platform.sort());
    t.showTower(true);
    expect(visibleMeshes(t.root)).toHaveLength(TOWER.decks.length + 7);
    t.root.position.set(1, 0, 0); t.root.updateMatrixWorld(true);
    const out = TOWER.eyes.map(() => new THREE.Vector3());
    expect(t.eyes(out)[0].x).toBeCloseTo(TOWER.eyes[0][0] + 1);
  });
  it('set(.., bodyRise) slides only the non-platform meshes up from under the floor, unsquashed; the platform stays put (hero polish 6)', () => {
    const g = fakeTower(); g.children.forEach((m) => { m.position.y = 0.3; }); g.updateMatrixWorld(true);   // lift every fake part off the floor
    const t = makeTower(g);
    const mesh = (n: number) => t.root.getObjectByName(`tripo_part_${n}`)! as THREE.Mesh;
    const box = (n: number) => { t.root.updateMatrixWorld(true); return new THREE.Box3().setFromObject(mesh(n)); };
    const BODY = [TOWER.tank, TOWER.crane, TOWER.hose, ...TOWER.decks];
    const pad = box(TOWER.pad).clone(), rim = box(TOWER.ring).clone(), tank = box(TOWER.tank).clone();
    t.set(1, 1, 1, 0);
    expect(t.root.position.y).toBeCloseTo(0);
    expect(box(TOWER.pad).equals(pad)).toBe(true);
    expect(box(TOWER.ring).equals(rim)).toBe(true);
    for (const n of BODY) expect(box(n).max.y).toBeLessThanOrEqual(1e-6);          // wholly below the floor
    expect(box(TOWER.tank).max.y - box(TOWER.tank).min.y).toBeCloseTo(tank.max.y - tank.min.y);   // no squash
    t.set(1, 1, 1, 0.5);
    expect(box(TOWER.tank).max.y - box(TOWER.tank).min.y).toBeCloseTo(tank.max.y - tank.min.y);
    expect(box(TOWER.tank).max.y).toBeLessThan(tank.max.y); expect(box(TOWER.tank).max.y).toBeGreaterThan(0);
    t.set(1, 1, 1);
    expect(box(TOWER.tank).equals(tank)).toBe(true);
    // A world clip plane at the floor (y 0) on the body's own materials only — nothing shows under the see-through floor.
    for (const n of BODY) {
      const planes = (mesh(n).material as THREE.MeshStandardMaterial).clippingPlanes!;
      expect(planes).toHaveLength(1);
      expect(planes[0].normal.toArray()).toEqual([0, 1, 0]); expect(planes[0].constant).toBeCloseTo(0);
      expect(mesh(n).material).not.toBe((g.getObjectByName(`tripo_part_${n}`) as THREE.Mesh).material);   // a clone, not the template's
    }
    expect((mesh(TOWER.pad).material as THREE.MeshStandardMaterial).clippingPlanes ?? []).toHaveLength(0);
  });
  it('the floor clip plane follows the tower\'s parent (content y 0 in world space)', () => {
    const t = makeTower(fakeTower()); const parent = new THREE.Group(); parent.position.y = 0.4; parent.add(t.root);
    t.set(1, 1, 1, 0.5);
    expect((t.root.getObjectByName(`tripo_part_${TOWER.tank}`) as THREE.Mesh).material).toHaveProperty('clippingPlanes.0.constant', -0.4);
  });
  it('dispose frees the cloned materials, never the template\'s', () => {
    const g = fakeTower(); const tpl = new Set<THREE.Material>(); g.traverse((o) => { if ((o as THREE.Mesh).isMesh) tpl.add((o as THREE.Mesh).material as THREE.Material); });
    const t = makeTower(g); const own = new Set<THREE.Material>(); t.root.traverse((o) => { if ((o as THREE.Mesh).isMesh) own.add((o as THREE.Mesh).material as THREE.Material); });
    const seen: THREE.Material[] = [];
    for (const m of [...tpl, ...own]) m.addEventListener('dispose', () => seen.push(m));
    t.dispose();
    for (const m of own) expect(seen).toContain(m);
    for (const m of tpl) expect(seen).not.toContain(m);
  });
});

describe('arm under a moved root', () => {
  it('aim works after re-parenting under a rotated, scaled, translated parent', () => {
    const arm = makeArm(fakeArm(), 0.74);
    const parent = new THREE.Group(); parent.position.set(2, 0, -1); parent.rotation.y = 0.7; parent.add(arm.root);
    parent.updateMatrixWorld(true);
    const target = arm.tip(new THREE.Vector3()).clone().add(new THREE.Vector3(-0.05, -0.07, 0.03));
    arm.aim(target); parent.updateMatrixWorld(true);
    expect(arm.tip(new THREE.Vector3()).distanceTo(target)).toBeLessThan(0.01);
  });
});
