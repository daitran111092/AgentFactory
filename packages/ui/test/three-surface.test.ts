import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { pickBand, sampleSurface } from '../src/three/fx/surface.ts';

const box = (w: number, h: number, d: number, at: THREE.Vector3) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d)); m.position.copy(at); m.updateMatrix(); return m;
};
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

describe('surface sampling (beam targets, as hologram.html stepBeams)', () => {
  it('samples on the meshes, in the given frame, sorted by height', () => {
    const a = box(1, 2, 1, new THREE.Vector3(0, 1, 0)), b = box(0.2, 0.2, 0.2, new THREE.Vector3(3, 0, 0));
    const s = sampleSurface([{ mesh: a, matrix: a.matrix }, { mesh: b, matrix: b.matrix }], 500, rnd);
    expect(s.count).toBe(500);
    for (let i = 1; i < s.count; i++) expect(s.pos[i * 3 + 1]).toBeGreaterThanOrEqual(s.pos[(i - 1) * 3 + 1]);
    for (let i = 0; i < s.count; i++) {
      const x = s.pos[i * 3], y = s.pos[i * 3 + 1];
      const onA = Math.abs(x) <= 0.5001 && y >= -0.0001 && y <= 2.0001, onB = Math.abs(x - 3) <= 0.1001 && Math.abs(y) <= 0.1001;
      expect(onA || onB).toBe(true);
    }
    const onB = Array.from({ length: s.count }, (_, i) => s.pos[i * 3]).filter((x) => x > 2).length;
    expect(onB).toBeLessThan(40);                                     // by area: the small box gets few points
  });
  it('pickBand: random points inside the height band; an empty band takes the nearest heights', () => {
    const a = box(1, 2, 1, new THREE.Vector3(0, 1, 0));
    const s = sampleSurface([{ mesh: a, matrix: a.matrix }], 2000, rnd);
    const out = Array.from({ length: 30 }, () => new THREE.Vector3());
    expect(pickBand(s, 0.98, 1.02, out, rnd)).toBe(30);
    for (const p of out) expect(p.y).toBeGreaterThanOrEqual(0.98), expect(p.y).toBeLessThanOrEqual(1.02);
    pickBand(s, 5, 5.01, out, rnd);                                   // above the mesh: the top-most points
    for (const p of out) expect(p.y).toBeGreaterThan(1.9);
    expect(pickBand(sampleSurface([], 10, rnd), 0, 1, out, rnd)).toBe(0);
  });
});
