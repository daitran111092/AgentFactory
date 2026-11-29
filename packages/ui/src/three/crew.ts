// The rocket's crew (spec §5): two welding arms on the floor outside the rim, sparks + a torch light at each tip.
// Lives in the stage's `content` frame (see director.ts).
import * as THREE from 'three';
import type { Pose } from './director.ts';
import { ARM } from './rig.ts';
import { weldPath } from './arm-path.ts';
import { makeArm, type ArmActor } from './actors/arm.ts';
import type { Sparks } from './fx/sparks.ts';

/** Arm scale (hero polish 3): standing on the floor outside the rim, 0.74 fell short of a wide part's upper half (the
 *  bent-elbow reach cap, REACH_MAX); 1.05 reaches it from the floor. */
export const ARM_SCALE = 1;
/** Half-width of an arm's base block at ARM_SCALE (measured in the browser: 0.41 square at scale 0.74). */
export const ARM_BASE_R = (0.206 / 0.74) * ARM_SCALE;
/** Where each arm's base joint stands (hero polish 3): on the floor just outside the platform rim (real pad radius 0.664 +
 *  the base half-width + a hair), ARM_MOUNT.back rad behind the x axis. */
const ARM_MOUNT = { r: 0.955, back: 0.75 } as const;
/** Arm placement in content space: the base joint, the root position that puts it there, and the yaw that faces the pad centre. */
export function armMount(side: -1 | 1): { joint: { x: number; z: number }; root: { x: number; z: number }; yaw: number } {
  const x = side * ARM_MOUNT.r * Math.cos(ARM_MOUNT.back), z = -ARM_MOUNT.r * Math.sin(ARM_MOUNT.back);
  const yaw = Math.atan2(z, -x);                                      // the arm faces +x: (cos yaw, −sin yaw) = towards the centre
  const b = ARM.joints.base[0] * ARM_SCALE;
  return { joint: { x, z }, root: { x: x - b * Math.cos(yaw), z: z + b * Math.sin(yaw) }, yaw };
}

/** Torch light at the weld (physical units, decay 2): the work sits ~0.05–0.2 from the tip, so a few tenths already light it
 *  warmly; brighter washed the part, arms and pad out to white under bloom (Task 10 visual pass, tuned by eye). */
export const TIP_LIGHT = { base: 0.12, flicker: 0.1, distance: 0.6 } as const;

/** One frame for the crew: the pose, the work's content-local box / centre / horizontal half-extent, and the stage clock. */
/** One arm's work: the part's content-local box, centre and horizontal half-extent. */
export interface CrewWork { lb: THREE.Box3; c: THREE.Vector3; half: number }
export interface CrewFrame { pose: Pose; lb: THREE.Box3; c: THREE.Vector3; half: number; t: number; still: boolean; idle: boolean; waiting: boolean; sceneKey: string;
  /** Parallel lanes (spec parallel-tasks §4.2): arm j welds per[j], or rests when null; absent = both arms on lb / c / half. */
  per?: (CrewWork | null)[] }
export interface ArmsCrew { update(f: CrewFrame): void; dispose(): void }

/** The two welding arms under `content`, built from `armTemplate`; tip sparks go to `sparks` (the director steps them). */
export function makeArmsCrew(content: THREE.Group, armTemplate: THREE.Object3D, sparks: Sparks): ArmsCrew {
  const paths = [weldPath(11), weldPath(29)];                         // one irregular weld path per arm (spec decision 13)
  // Tip lights belong to the stage from the start (intensity 0) so the scene's light count never changes when
  // arms appear, hide or get created — three recompiles every lit material on a light-count change.
  const tipLights = [0, 1].map(() => { const l = new THREE.PointLight('#ffb35c', 0, TIP_LIGHT.distance); content.add(l); return l; });
  const mounts = ([-1, 1] as const).map(armMount);
  const arms: ArmActor[] = mounts.map((m) => {                       // on the floor outside the rim, behind either side of the rocket
    const a = makeArm(armTemplate, ARM_SCALE); a.root.name = 'arm';
    (a.root.userData.light as THREE.PointLight | undefined)?.removeFromParent();   // the stage's tipLights replace it
    a.root.rotation.y = m.yaw;
    a.root.position.set(m.root.x, 0, m.root.z);
    a.root.visible = false;
    content.add(a.root); return a;
  });
  const _v = new THREE.Vector3(), _w = new THREE.Vector3();

  return {
    // Arms: weld along their own path on each side of the work, sparks + tip light.
    // Session idle on a resting scene: arms hold their last pose (spec §5 "đứng yên tư thế cuối").
    update({ pose, lb, c, half, t, still, idle, waiting, sceneKey, per }) {
      for (const l of tipLights) l.intensity = 0;
      arms.forEach((a, j) => {
        a.root.visible = pose.arms !== 'hidden';
        const light = tipLights[j];
        const key = per ? `${sceneKey}/${per.map((w) => (w ? 'w' : '-')).join('')}` : sceneKey;
        if (pose.arms === 'hidden' || (idle && a.root.userData.posed === key)) return;   // same resting scene: hold
        a.root.userData.posed = key;
        const w = per ? per[j] : { lb, c, half };
        if (pose.arms === 'rest' || !w) { a.rest(still ? 0 : t + j * 1.7); return; }
        const path = paths[j](t + j * 3.1, still);
        const y = w.lb.min.y + path.y01 * (w.lb.max.y - w.lb.min.y);
        // The side of the work facing this arm's base, nudged sideways along the path.
        const { joint } = mounts[j], ux = joint.x - w.c.x, uz = joint.z - w.c.z, ul = Math.hypot(ux, uz) || 1;
        _w.set(w.c.x + (ux / ul) * (w.half + 0.01) - (uz / ul) * path.dx, y, w.c.z + (uz / ul) * (w.half + 0.01) + (ux / ul) * path.dx);
        a.aim(content.localToWorld(_w));
        const live = !still && !idle && !waiting;
        if (live) {
          content.worldToLocal(a.tip(light.position));
          light.intensity = TIP_LIGHT.base + Math.random() * TIP_LIGHT.flicker;
          if (Math.random() < 0.6) sparks.emit(content.worldToLocal(a.tip(_v)), 3);
        }
      });
    },
    dispose() { for (const a of arms) a.dispose(); },
  };
}
