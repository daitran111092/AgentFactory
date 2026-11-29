// Launch tower actor: textured template clone; rises from under the floor, hose and crane swing away when stowed.
// Meshes share the template's geometry (never disposed here) but own cloned materials (self-lit; the body's clip at the floor),
// disposed with the actor.
import * as THREE from 'three';
import { TOWER } from '../rig.ts';
import { EMISSIVE, selfLit } from '../look.ts';

export interface TowerActor {
  root: THREE.Group;
  /** `rise` moves the whole root (pad included); `bodyRise` slides only the non-platform parts up from under the floor
   *  (0: wholly below the root's y = 0, 1: in place; never squashed). The body's materials clip at the parent's y = 0
   *  (world space), so nothing shows below the see-through floor. */
  set(rise: number, hose: number, crane: number, bodyRise?: number): void;
  padTop(out: THREE.Vector3): THREE.Vector3;
  /** Platform (TOWER.padParts) always shown; tower body, tank, decks, hose and crane only when on (finish / ready). */
  showTower(on: boolean): void;
  /** World positions of TOWER.eyes (the platform's yellow clamps). */
  eyes(out: THREE.Vector3[]): THREE.Vector3[];
  dispose(): void;
}

const partNo = (name: string): number => { const m = /(\d+)$/.exec(name); return m ? Number(m[1]) : NaN; };
const UP = new THREE.Vector3(0, 1, 0);
/** Stowed angles (rad): the hose swung away from the pad, the crane's free end tipped up. */
const STOW = { hose: 0.9, crane: 1.2 } as const;

export function makeTower(template: THREE.Object3D): TowerActor {
  const root = new THREE.Group();
  template.updateMatrixWorld(true);
  const src = new Map<number, THREE.Mesh>();
  template.traverse((o) => { if ((o as THREE.Mesh).isMesh) src.set(partNo(o.name), o as THREE.Mesh); });
  const boxOf = (n: number): THREE.Box3 => {
    const m = src.get(n); const b = new THREE.Box3();
    if (m) { if (!m.geometry.boundingBox) m.geometry.computeBoundingBox(); b.copy(m.geometry.boundingBox!).applyMatrix4(m.matrixWorld); }
    return b;
  };
  const centre = (n: number) => boxOf(n).getCenter(new THREE.Vector3());

  const padBox = boxOf(TOWER.pad), padC = padBox.getCenter(new THREE.Vector3());
  const hoseBox = boxOf(TOWER.hose);
  // Pivots: hose top end; crane end on the tower side (nearest the tower body = ring).
  const hosePivot = hoseBox.isEmpty() ? new THREE.Vector3() : new THREE.Vector3((hoseBox.min.x + hoseBox.max.x) / 2, hoseBox.max.y, (hoseBox.min.z + hoseBox.max.z) / 2);
  const craneBox = boxOf(TOWER.crane), ringC = centre(TOWER.ring);
  const craneC = craneBox.getCenter(new THREE.Vector3());
  const craneAlongX = craneBox.max.x - craneBox.min.x >= craneBox.max.z - craneBox.min.z;
  const cp = craneC.clone();
  if (craneAlongX) cp.x = Math.abs(craneBox.min.x - ringC.x) <= Math.abs(craneBox.max.x - ringC.x) ? craneBox.min.x : craneBox.max.x;
  else cp.z = Math.abs(craneBox.min.z - ringC.z) <= Math.abs(craneBox.max.z - ringC.z) ? craneBox.min.z : craneBox.max.z;
  const cranePivot = cp;

  const hoseG = new THREE.Group(), craneG = new THREE.Group();
  hoseG.position.copy(hosePivot); craneG.position.copy(cranePivot);
  const body = new THREE.Group();                           // everything but the platform; slides up out of the floor
  body.add(hoseG, craneG); root.add(body);
  // Owned materials: one clone per template material and role (platform / body), self-lit; the body's clip at the floor.
  const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const clones = new Map<string, THREE.Material>();
  const own = (m: THREE.Material, isBody: boolean): THREE.Material => {
    const key = `${m.uuid}/${isBody}`; let c = clones.get(key);
    if (!c) { c = selfLit(m.clone(), EMISSIVE.pad); if (isBody) c.clippingPlanes = [floor]; clones.set(key, c); }
    return c;
  };
  for (const [n, m] of src) {
    const isBody = !TOWER.padParts.includes(n);
    const mat = Array.isArray(m.material) ? m.material.map((x) => own(x, isBody)) : own(m.material, isBody);
    const mesh = new THREE.Mesh(m.geometry, mat); mesh.name = m.name;
    mesh.applyMatrix4(m.matrixWorld);
    if (n === TOWER.hose || n === TOWER.connector) { mesh.position.sub(hosePivot); hoseG.add(mesh); }
    else if (n === TOWER.crane) { mesh.position.sub(cranePivot); craneG.add(mesh); }
    else (TOWER.padParts.includes(n) ? root : body).add(mesh);
  }

  // Hose swings away from the pad about a horizontal axis through its top; crane lifts about its tower-side end.
  const away = new THREE.Vector3(hosePivot.x - padC.x, 0, hosePivot.z - padC.z);
  if (away.lengthSq() < 1e-8) away.set(1, 0, 0); away.normalize();
  const hoseAxis = away.clone().cross(UP).normalize();            // + angle swings the hanging hose toward `away`
  const craneDir = new THREE.Vector3(craneC.x - cranePivot.x, 0, craneC.z - cranePivot.z);
  if (craneDir.lengthSq() < 1e-8) craneDir.copy(craneAlongX ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1)); craneDir.normalize();
  const craneAxis = craneDir.clone().cross(UP).normalize();       // + angle tips the free end upward

  // How far the body sinks at bodyRise 0: its top in the root frame, in place or with hose + crane stowed (the crane's
  // free end tips up), whichever is higher — so nothing pokes out of the floor before it rises.
  const topOfBody = () => { root.updateMatrixWorld(true); const b = new THREE.Box3().setFromObject(body); return b.isEmpty() ? 0 : b.max.y - root.position.y; };
  let bodyTop = topOfBody();
  hoseG.quaternion.setFromAxisAngle(hoseAxis, STOW.hose); craneG.quaternion.setFromAxisAngle(craneAxis, STOW.crane);
  bodyTop = Math.max(0, bodyTop, topOfBody());
  hoseG.quaternion.identity(); craneG.quaternion.identity();

  return {
    root,
    set(rise, hose, crane, bodyRise = 1) {
      root.position.y = (rise - 1) * 0.9;
      body.position.y = -(1 - Math.min(1, Math.max(0, bodyRise))) * bodyTop;
      const p = root.parent;                                 // the floor: the parent's y = 0, in world space
      if (p) { p.updateWorldMatrix(true, false); floor.constant = -new THREE.Vector3().applyMatrix4(p.matrixWorld).y; } else floor.constant = 0;
      hoseG.quaternion.setFromAxisAngle(hoseAxis, (1 - hose) * STOW.hose);
      craneG.quaternion.setFromAxisAngle(craneAxis, (1 - crane) * STOW.crane);
    },
    padTop(out) {
      root.updateWorldMatrix(true, false);
      return out.set(padC.x, padBox.max.y, padC.z).applyMatrix4(root.matrixWorld);
    },
    showTower(on) { body.visible = on; },
    eyes(out) {
      root.updateWorldMatrix(true, false);
      TOWER.eyes.forEach((e, i) => out[i]?.set(e[0], e[1], e[2]).applyMatrix4(root.matrixWorld));
      return out;
    },
    dispose() { for (const c of clones.values()) c.dispose(); clones.clear(); root.removeFromParent(); },
  };
}
