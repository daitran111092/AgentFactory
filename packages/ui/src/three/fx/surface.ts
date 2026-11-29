// Points on a model's surface sorted by height — what the projector beams land on (hologram.html stepBeams:
// a random point of the thin band at the scan line, not a ring round it).
import * as THREE from 'three';
import { MeshSurfaceSampler } from 'three/examples/jsm/math/MeshSurfaceSampler.js';

export interface Surface { count: number; pos: Float32Array }
export interface SurfaceItem { mesh: THREE.Mesh; matrix: THREE.Matrix4 }

/** `n` points over the meshes (by area), each mapped by its matrix into the caller's frame, sorted by y. */
export function sampleSurface(items: SurfaceItem[], n: number, rnd: () => number = Math.random): Surface {
  const parts = items.filter((it) => it.mesh.geometry?.attributes.position).map((it) => {
    const s = new MeshSurfaceSampler(it.mesh);
    (s as unknown as { setRandomGenerator(f: () => number): void }).setRandomGenerator(rnd);   // in the JS, missing from @types/three
    s.build();
    return { it, s, area: s.distribution ? s.distribution[s.distribution.length - 1] : 0 };
  }).filter((p) => p.area > 0);
  const total = parts.reduce((a, p) => a + p.area, 0);
  if (!parts.length || n <= 0) return { count: 0, pos: new Float32Array(0) };
  const pts: THREE.Vector3[] = [];
  parts.forEach((p, i) => {
    const m = i === parts.length - 1 ? n - pts.length : Math.round((n * p.area) / total);
    for (let j = 0; j < m; j++) { const v = new THREE.Vector3(); p.s.sample(v); pts.push(v.applyMatrix4(p.it.matrix)); }
  });
  pts.sort((a, b) => a.y - b.y);
  const pos = new Float32Array(pts.length * 3);
  pts.forEach((v, i) => pos.set([v.x, v.y, v.z], i * 3));
  return { count: pts.length, pos };
}

const lowerBound = (s: Surface, y: number) => {
  let lo = 0, hi = s.count;
  while (lo < hi) { const m = (lo + hi) >> 1; if (s.pos[m * 3 + 1] < y) lo = m + 1; else hi = m; }
  return lo;
};

/** Fills `out` with random points whose y is in [y0, y1] (none there: the nearest heights). Returns how many. */
export function pickBand(s: Surface, y0: number, y1: number, out: THREE.Vector3[], rnd: () => number = Math.random): number {
  if (!s.count) return 0;
  let a = lowerBound(s, y0), b = lowerBound(s, y1 + 1e-9);
  if (b <= a) { a = Math.min(Math.max(0, a - 6), s.count - 1); b = Math.min(s.count, a + 12); }
  for (const p of out) { const i = a + Math.floor(rnd() * (b - a)); p.set(s.pos[i * 3], s.pos[i * 3 + 1], s.pos[i * 3 + 2]); }
  return out.length;
}
