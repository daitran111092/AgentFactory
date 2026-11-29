import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { droneSectors, droneSpot, makeDroneCrew } from '../src/three/actors/drone.ts';
import { DRONE, TOWER, TOWER_SCALE } from '../src/three/rig.ts';
import { fakeDrone } from './helpers/three-fakes.ts';

// The real clamp tops (uneven: 32°, 96°, 247°, 316°), at stage scale.
const perches = TOWER.eyes.map(([x, y, z]) => new THREE.Vector3(x, y, z).multiplyScalar(TOWER_SCALE));
const ang = (v: THREE.Vector3) => Math.atan2(v.z, v.x);
const inSector = (a: number, s: { from: number; to: number }) => { for (const k of [-2, 0, 2]) { const b = a + k * Math.PI; if (b >= s.from - 1e-9 && b <= s.to + 1e-9) return true; } return false; };
const box = new THREE.Box3(new THREE.Vector3(-0.15, 0.3, -0.15), new THREE.Vector3(0.15, 0.6, 0.15));

describe('drone sectors (spec §6)', () => {
  it('each sector holds its own perch and no two sectors overlap', () => {
    const s = droneSectors(perches);
    perches.forEach((p, j) => expect(inSector(ang(p), s[j])).toBe(true));
    for (let a = -Math.PI; a < Math.PI; a += 0.01) expect(s.filter((x) => inSector(a, x)).length).toBeLessThanOrEqual(1);
  });
  it('work spots stay inside the sector and the radius band, drones never close, out of phase', () => {
    const s = droneSectors(perches); const v = perches.map(() => new THREE.Vector3());
    let phaseDiff = 0;
    for (let i = 0; i < 10_000; i++) {
      const t = i * 0.037;
      perches.forEach((_, j) => droneSpot(j, t, s[j], box, v[j]));
      v.forEach((p, j) => { expect(inSector(ang(p), s[j])).toBe(true); const r = Math.hypot(p.x, p.z); expect(r).toBeGreaterThanOrEqual(DRONE.rMin - 1e-6); expect(r).toBeLessThanOrEqual(DRONE.rMax + 1e-6); });
      for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) expect(v[a].distanceTo(v[b])).toBeGreaterThan(0.15);
      const f = (j: number) => (ang(v[j]) - s[j].from + 4 * Math.PI) % (2 * Math.PI) / (s[j].to - s[j].from);
      phaseDiff = Math.max(phaseDiff, Math.abs(f(0) - f(1)));
    }
    expect(phaseDiff).toBeGreaterThan(0.3);
  });
});

describe('drone crew', () => {
  it('perched: sits on its clamp top; working: faces the work (< 5°)', () => {
    const c = makeDroneCrew(fakeDrone(), perches);
    c.perch(); c.update(0, 10, false);
    c.drones.forEach((d, j) => expect(d.position.distanceTo(perches[j])).toBeLessThan(1e-3));
    c.work(box); for (let i = 0; i < 60; i++) c.update(i / 30, 1 / 30, false);
    const centre = box.getCenter(new THREE.Vector3()), fwd = new THREE.Vector3();
    for (const d of c.drones) {
      d.updateMatrixWorld(true); d.getWorldDirection(fwd);
      const want = centre.clone().sub(d.getWorldPosition(new THREE.Vector3())).normalize();
      expect(fwd.angleTo(want)).toBeLessThan((5 * Math.PI) / 180);
    }
    c.dispose();
  });
  it('reduced motion: still drones hold one spot per sector, still facing the work', () => {
    const c = makeDroneCrew(fakeDrone(), perches); c.work(box);
    c.update(1, 1 / 30, true); const a = c.drones.map((d) => d.position.clone());
    c.update(9, 1 / 30, true); c.drones.forEach((d, j) => expect(d.position.distanceTo(a[j])).toBeLessThan(1e-6));
  });
  it('reduced motion: still drones sit mid-sector (angle, radius and height all at the middle)', () => {
    const c = makeDroneCrew(fakeDrone(), perches); c.work(box); c.update(3.7, 1 / 30, true);
    c.drones.forEach((d, j) => {
      const s = c.sectors[j]; expect(ang(d.position)).toBeCloseTo(Math.atan2(Math.sin((s.from + s.to) / 2), Math.cos((s.from + s.to) / 2)), 6);
      expect(Math.hypot(d.position.x, d.position.z)).toBeCloseTo((DRONE.rMin + DRONE.rMax) / 2, 6);
      expect(d.position.y).toBeCloseTo(Math.max(perches[j].y, (box.min.y - 0.05 + box.max.y + 0.15) / 2), 6);
    });
  });
  it('a work spot never goes below the floor it is given (the clamp top)', () => {
    const low = new THREE.Box3(new THREE.Vector3(-0.1, -0.2, -0.1), new THREE.Vector3(0.1, 0.05, 0.1)), s = droneSectors(perches), v = new THREE.Vector3();
    for (let i = 0; i < 2000; i++) perches.forEach((p, j) => expect(droneSpot(j, i * 0.05, s[j], low, v, p.y).y).toBeGreaterThanOrEqual(p.y));
  });
  it('working a low part, drones never dip below their clamp tops into the platform', () => {
    const low = new THREE.Box3(new THREE.Vector3(-0.1, -0.2, -0.1), new THREE.Vector3(0.1, 0.05, 0.1)), c = makeDroneCrew(fakeDrone(), perches); c.work(low);
    for (let i = 0; i < 600; i++) { c.update(i / 30, 1 / 30, false); c.drones.forEach((d, j) => expect(d.position.y).toBeGreaterThanOrEqual(perches[j].y - 1e-9)); }
  });
  it('perch() flies the drones home over DRONE.ease instead of teleporting', () => {
    const c = makeDroneCrew(fakeDrone(), perches); c.work(box);
    for (let i = 0; i < 60; i++) c.update(i / 30, 1 / 30, false);
    c.perch(); for (let i = 0; i < 3; i++) c.update(2 + i / 30, 1 / 30, false);
    c.drones.forEach((d, j) => expect(d.position.distanceTo(perches[j])).toBeGreaterThan(0.02));
    for (let i = 0; i < 30; i++) c.update(2.1 + i / 30, 1 / 30, false);
    c.drones.forEach((d, j) => expect(d.position.distanceTo(perches[j])).toBeLessThan(1e-3));
  });
  it('eyes sit in front of each drone body', () => {
    const c = makeDroneCrew(fakeDrone(), perches); c.perch(); c.update(0, 10, false);
    const e = c.eyes(perches.map(() => new THREE.Vector3()));
    e.forEach((p, j) => { expect(p.y).toBeGreaterThan(perches[j].y); expect(Math.hypot(p.x, p.z)).toBeLessThan(Math.hypot(perches[j].x, perches[j].z)); });
  });

  it('assign: each drone works on its own box, a null one stays perched (parallel tasks §5)', () => {
    const perches = [0, 1, 2, 3].map((j) => new THREE.Vector3(Math.cos(j * Math.PI / 2) * 0.6, 0.05, Math.sin(j * Math.PI / 2) * 0.6));
    const c = makeDroneCrew(fakeDrone(), perches);
    // a on the +x side (drone 0's sector), b on the -x side (drone 2's sector): drones stay in their own sectors
    const a = new THREE.Box3(new THREE.Vector3(0.3, 0.1, -0.05), new THREE.Vector3(0.4, 0.3, 0.05));
    const b = new THREE.Box3(new THREE.Vector3(-0.4, 0.1, -0.05), new THREE.Vector3(-0.3, 0.3, 0.05));
    c.assign([a, a, b, null]);
    for (let i = 0; i < 90; i++) c.update(i / 30, 1 / 30, false);
    const ca = a.getCenter(new THREE.Vector3()), cb = b.getCenter(new THREE.Vector3());
    expect(c.drones[0].position.distanceTo(ca)).toBeLessThan(c.drones[0].position.distanceTo(cb));
    expect(c.drones[2].position.distanceTo(cb)).toBeLessThan(c.drones[2].position.distanceTo(ca));
    expect(c.drones[3].position.distanceTo(perches[3])).toBeLessThan(1e-3);
  });
});
