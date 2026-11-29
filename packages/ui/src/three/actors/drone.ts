// Drone crew (Gundam, spec §6): four drones parked on the platform's yellow clamps; while a part is built they fly free in
// their own sector (clamp-angle Voronoi minus a margin, so they never cross), out of phase, always facing the work.
import * as THREE from 'three';
import { DRONE } from '../rig.ts';

export interface Sector { from: number; to: number }
const TAU = Math.PI * 2;

export function droneSectors(perches: THREE.Vector3[], margin: number = DRONE.margin): Sector[] {
  const a = perches.map((p) => Math.atan2(p.z, p.x));
  const order = a.map((v, j) => j).sort((x, y) => a[x] - a[y]);
  const out: Sector[] = new Array(perches.length);
  order.forEach((j, k) => {
    const prev = a[order[(k - 1 + order.length) % order.length]] - (k === 0 ? TAU : 0);
    const next = a[order[(k + 1) % order.length]] + (k === order.length - 1 ? TAU : 0);
    out[j] = { from: (prev + a[j]) / 2 + margin, to: (a[j] + next) / 2 - margin };
  });
  return out;
}

/** Smooth noise in [-1, 1]: two sines with per-drone frequencies / phases (free, non-repeating, out of sync). */
const wave = (j: number, axis: number, t: number) => {
  const f1 = 0.31 + 0.07 * j + 0.05 * axis, f2 = 0.73 + 0.11 * j + 0.09 * axis, p = j * 1.9 + axis * 2.7;
  return 0.6 * Math.sin(t * f1 + p) + 0.4 * Math.sin(t * f2 + 1.3 * p);
};

/** Where drone `j` works at `t`: in its sector, the `radius` band (the hero's crewRadius, spec §3), and a height band round `box` — never below `floor` (its
 *  clamp top, so it cannot dip into the platform). `mid` (reduced motion, spec §6): the middle of every band. */
export function droneSpot(j: number, t: number, s: Sector, box: THREE.Box3, out: THREE.Vector3, floor = -Infinity, mid = false, radius: [number, number] = [DRONE.rMin, DRONE.rMax]): THREE.Vector3 {
  const u = (axis: number) => (mid ? 0.5 : 0.5 + 0.5 * wave(j, axis, t));
  const a = s.from + (s.to - s.from) * u(0);
  const r = radius[0] + (radius[1] - radius[0]) * u(1);
  const y = box.min.y - 0.05 + (box.max.y + 0.15 - (box.min.y - 0.05)) * u(2);
  return out.set(Math.cos(a) * r, Math.max(floor, y), Math.sin(a) * r);
}

export interface DroneCrew {
  root: THREE.Group; drones: THREE.Object3D[]; sectors: Sector[];
  perch(): void; work(box: THREE.Box3): void;
  /** Drone j works on `boxes[j]`, or perches when null (parallel lanes). */
  assign(boxes: (THREE.Box3 | null)[]): void;
  update(t: number, dt: number, still: boolean): void;
  /** Eye positions (root frame), one per drone. */
  eyes(out: THREE.Vector3[]): THREE.Vector3[];
  dispose(): void;
}

export function makeDroneCrew(template: THREE.Object3D, perches: THREE.Vector3[], scale: number = DRONE.scale, radius: [number, number] = [DRONE.rMin, DRONE.rMax]): DroneCrew {
  const root = new THREE.Group(); root.name = 'drones';
  const sectors = droneSectors(perches);
  const drones = perches.map((p, j) => {
    const d = template.clone(true); d.name = `drone-${j}`; d.scale.setScalar(scale); d.position.copy(p);
    d.lookAt(0, p.y, 0); root.add(d); return d;
  });
  const eyeLocal = new THREE.Vector3(...DRONE.eye);
  const target: (THREE.Box3 | null)[] = perches.map(() => null), lastBox: (THREE.Box3 | null)[] = perches.map(() => null);
  const m = perches.map(() => 0);                                     // per drone: 0 perched … 1 working (eased)
  const spot = new THREE.Vector3(), centre = new THREE.Vector3(), look = new THREE.Vector3();
  const assign = (boxes: (THREE.Box3 | null)[]) => perches.forEach((_, j) => {
    const b = boxes[j] ?? null; target[j] = b ? b.clone() : null; if (b) lastBox[j] = target[j];
  });
  return {
    root, drones, sectors,
    perch() { assign(perches.map(() => null)); },
    work(box) { assign(perches.map(() => box)); },
    assign,
    update(t, dt, still) {
      drones.forEach((d, j) => {
        const want = target[j] ? 1 : 0;
        m[j] = still ? want : want > m[j] ? Math.min(1, m[j] + dt / DRONE.ease) : Math.max(0, m[j] - dt / DRONE.ease);
        const e = m[j] * m[j] * (3 - 2 * m[j]), p = perches[j], lb = lastBox[j];
        if (lb && m[j] > 0) droneSpot(j, t, sectors[j], lb, spot, p.y, still, radius); else spot.copy(p);
        d.position.copy(p).lerp(spot, e);
        // Face the work while flying (also on the way home); turn to the pad centre once nearly perched.
        if (lb && (target[j] || m[j] > 0.5)) d.lookAt(lb.getCenter(centre)); else d.lookAt(look.set(0, p.y, 0));
      });
    },
    eyes(out) { drones.forEach((d, j) => { d.updateMatrixWorld(true); out[j]?.copy(eyeLocal).applyMatrix4(d.matrix); }); return out; },
    dispose() { root.removeFromParent(); },                          // geometry / materials belong to the shared template
  };
}
