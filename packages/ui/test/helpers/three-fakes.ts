// Fake Tripo models for the 3D actor / director tests: tiny meshes named like the real exports (`tripo_part_N`).
import * as THREE from 'three';
import type { Assets } from '../../src/three/assets.ts';
import { ARM, ROCKET_ORDER, TOWER } from '../../src/three/rig.ts';
import { HEROES, heroOf, type HeroKey } from '../../src/three/heroes.ts';

/** One small box (own standard material, like the GLTF exports) per part number, named `tripo_part_N`. */
export const named = (ids: number[]) => { const g = new THREE.Group(); for (const n of ids) { const m = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.02, 0.02), new THREE.MeshStandardMaterial()); m.name = `tripo_part_${n}`; g.add(m); } g.updateMatrixWorld(true); return g; };

/** Tower: pad, a platform part (12), rim, crane, hose, connector, tank and decks spread along x. */
export const fakeTower = () => { const g = named([TOWER.pad, 12, TOWER.ring, TOWER.crane, TOWER.hose, TOWER.connector, TOWER.tank, ...TOWER.decks]); g.children.forEach((m, i) => { m.position.x = i * 0.1; }); g.updateMatrixWorld(true); return g; };

/** Arm: a base part plus every joint group's parts. */
export const fakeArm = () => named([0, ...ARM.turret, ...ARM.lower, ...ARM.upper, ...ARM.fore]);

/** Rocket: one cylinder per ROCKET_ORDER part stacked upward, plus a rivet at upper-body height. */
export function template(): THREE.Group {
  const g = new THREE.Group();
  const add = (n: number, y: number, h = 0.05, seg = 8) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, h, seg, 1), new THREE.MeshStandardMaterial()); m.name = `tripo_part_${n}`; m.position.y = y; g.add(m); };
  ROCKET_ORDER.flat().forEach((n, k) => add(n, 0.05 + k * 0.06, 0.05, 32));
  add(30, 1.01, 0.01, 3);            // a rivet at upper-body height (part 1 is 17th in order ⇒ y = 0.05 + 16·0.06 = 1.01)
  g.updateMatrixWorld(true); return g;
}

/** Gundam (raw frame, faces −x): feet 5 (x −0.1) and 6 (x +0.1… after yaw: left/right), legs 9, body 3, head 19, a wide
 *  back sword 2 (+x raw = behind), and a small trim 40 at body height. */
export function gundamTemplate(): THREE.Group {
  const g = new THREE.Group();
  const add = (n: number, [x, y, z]: number[], [w, h, d]: number[], seg = 8) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d, seg, seg, seg), new THREE.MeshStandardMaterial()); m.name = `tripo_part_${n}`; m.position.set(x, y, z); g.add(m); };
  add(5, [0, 0.05, -0.1], [0.08, 0.1, 0.06]); add(6, [0, 0.05, 0.1], [0.08, 0.1, 0.06]);
  add(9, [0, 0.3, 0], [0.1, 0.4, 0.25]); add(3, [0, 0.6, 0], [0.15, 0.3, 0.3]); add(19, [0, 0.9, 0], [0.1, 0.12, 0.1]);
  add(2, [0.2, 0.7, 0], [0.05, 0.05, 0.7]);                 // back sword: behind (raw +x) and wide
  add(40, [-0.05, 0.62, 0], [0.02, 0.02, 0.02], 1);          // small trim (12 tris) at body height
  g.updateMatrixWorld(true); return g;
}


/** Names of the meshes under `root` that are visible all the way up to it. */
export function visibleMeshNames(root: THREE.Object3D): string[] {
  const out: string[] = [];
  const shown = (x: THREE.Object3D | null): boolean => !x || (x.visible && (x === root || shown(x.parent)));
  root.traverse((o) => { if ((o as THREE.Mesh).isMesh && shown(o)) out.push(o.name); });
  return out;
}

/** A drone template: a body sphere at the origin's feet (+y 0.43), as the real drone model is built. */
export const fakeDrone = () => { const g = new THREE.Group(); const m = new THREE.Mesh(new THREE.SphereGeometry(0.4, 8, 6), new THREE.MeshStandardMaterial()); m.position.y = 0.43; g.add(m); g.updateMatrixWorld(true); return g; };

/** The hero's four models as loaded GLTFs (only `scene` is read by the stage): rocket + arm, or gundam + drone. */
export const fakeAssets = (hero: HeroKey = HEROES[0].key): Assets => ({
  hero, tower: { scene: fakeTower() }, engineer: { scene: new THREE.Group(), animations: [] },
  ...(heroOf(hero).crew === 'arms' ? { model: { scene: template() }, crew: { scene: fakeArm() } } : { model: { scene: gundamTemplate() }, crew: { scene: fakeDrone() } }),
}) as unknown as Assets;
