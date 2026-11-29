// Robot arm actor (spike arm.html): Tripo parts → nested pivot groups root → yaw(base) → shoulder(S) → elbow(E) → wrist(W).
// Meshes share the template's geometry (never disposed here) but own self-lit material clones (disposed with the arm).
// IK runs in unscaled arm-local units.
import * as THREE from 'three';
import { ARM } from '../rig.ts';
import { solveArm } from '../ik.ts';
import { EMISSIVE, selfLit } from '../look.ts';

export interface ArmActor { root: THREE.Group; aim(worldTarget: THREE.Vector3): void; rest(t: number): void; tip(out: THREE.Vector3): THREE.Vector3; dispose(): void }

const v3 = (a: [number, number, number]) => new THREE.Vector3(a[0], a[1], a[2]);
const partNo = (name: string): number => { const m = /(\d+)$/.exec(name); return m ? Number(m[1]) : NaN; };

export function makeArm(template: THREE.Object3D, scale: number): ArmActor {
  const J = { base: v3(ARM.joints.base), S: v3(ARM.joints.S), E: v3(ARM.joints.E), W: v3(ARM.joints.W), tip: v3(ARM.joints.tip) };
  const root = new THREE.Group(); root.scale.setScalar(scale);
  const pivot = (parent: THREE.Object3D, at: THREE.Vector3, from: THREE.Vector3) => { const p = new THREE.Group(); p.position.copy(at).sub(from); parent.add(p); return p; };
  const yaw = pivot(root, J.base, new THREE.Vector3());
  const shoulder = pivot(yaw, J.S, J.base), elbow = pivot(shoulder, J.E, J.S), wrist = pivot(elbow, J.W, J.E);
  const slots: [number[], THREE.Object3D, THREE.Vector3][] = [
    [ARM.turret, yaw, J.base], [ARM.lower, shoulder, J.S], [ARM.upper, elbow, J.E], [ARM.fore, wrist, J.W],
  ];
  const owner = (n: number): [THREE.Object3D, THREE.Vector3] => {
    for (const [ids, grp, at] of slots) if (ids.includes(n)) return [grp, at];
    return [root, new THREE.Vector3()];
  };

  template.updateMatrixWorld(true);
  const src: THREE.Mesh[] = [];
  template.traverse((o) => { if ((o as THREE.Mesh).isMesh) src.push(o as THREE.Mesh); });
  const clones = new Map<THREE.Material, THREE.Material>();
  const own = (m: THREE.Material) => { let c = clones.get(m); if (!c) { c = selfLit(m.clone(), EMISSIVE.arm); clones.set(m, c); } return c; };
  for (const m of src) {
    const [grp, at] = owner(partNo(m.name));
    const mesh = new THREE.Mesh(m.geometry, Array.isArray(m.material) ? m.material.map(own) : own(m.material));   // shared geometry, owned material
    mesh.applyMatrix4(m.matrixWorld); mesh.position.sub(at);
    grp.add(mesh);
  }
  const tipObj = new THREE.Object3D(); tipObj.position.copy(J.tip).sub(J.W); wrist.add(tipObj);
  const light = new THREE.PointLight('#ffb35c', 0, 0.9); tipObj.add(light);
  root.userData.light = light;

  const _v = new THREE.Vector3();
  const aim = (worldTarget: THREE.Vector3) => {
    root.updateWorldMatrix(true, false);                        // honour a re-parented / moved / scaled root
    const l = root.worldToLocal(_v.copy(worldTarget));          // arm-local, unscaled
    const a = solveArm([l.x, l.y, l.z]);
    yaw.rotation.y = a.yaw; shoulder.rotation.z = a.shoulder; elbow.rotation.z = a.elbow; wrist.rotation.z = a.wrist;
  };
  return {
    root, aim,
    rest(t) {
      // Hover above the work centre with a slow bob (arm-local → world).
      _v.set(0.3, 0.62 + Math.sin(t * 1.3) * 0.03, 0.04 * Math.sin(t * 0.7));
      root.updateWorldMatrix(true, false);
      aim(root.localToWorld(_v));
    },
    tip(out) { tipObj.updateWorldMatrix(true, false); return tipObj.getWorldPosition(out); },
    dispose() { for (const c of clones.values()) c.dispose(); clones.clear(); root.removeFromParent(); },
  };
}
