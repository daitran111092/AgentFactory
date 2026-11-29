import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { MOCKUP_CAM_DIST, cloudPointScale, makeCloud } from '../src/three/fx/cloud.ts';
import { hologramMaterial } from '../src/three/fx/hologram.ts';
import { makeProjector, WARM_BEAM } from '../src/three/fx/projector.ts';
import { makeSparks } from '../src/three/fx/sparks.ts';
import { makeFlame } from '../src/three/fx/flame.ts';
import { auraMaterial } from '../src/three/fx/aura.ts';

const EYES = () => [new THREE.Vector3(0.5, 0.1, 0), new THREE.Vector3(-0.5, 0.1, 0), new THREE.Vector3(0, 0.1, 0.5), new THREE.Vector3(0, 0.1, -0.5)];
const box = () => { const m = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1)); m.updateMatrixWorld(); return m; };

describe('fx', () => {
  it('cloud point scale: the pixel ratio (as hologram.html), and no smaller than the mockup at a farther camera', () => {
    expect(cloudPointScale(2, MOCKUP_CAM_DIST)).toBeCloseTo(2);
    expect(cloudPointScale(1, MOCKUP_CAM_DIST)).toBeCloseTo(1);
    expect(cloudPointScale(2, MOCKUP_CAM_DIST * 1.6)).toBeCloseTo(3.2);   // farther: grow so points keep the mockup's on-screen size
    expect(cloudPointScale(2, MOCKUP_CAM_DIST * 0.5)).toBeCloseTo(2);     // closer: never shrink below the mockup scale
  });

  it('cloud: count points, home positions on the meshes, form/reveal uniforms', () => {
    const c = makeCloud([box(), box()], 1000);
    const pos = c.points.geometry.getAttribute('position');
    expect(pos.count).toBe(1000);
    for (let i = 0; i < 50; i++) expect(Math.abs(pos.getY(i))).toBeLessThanOrEqual(1.0001);
    c.set(0.5, 0.3, 1); const u = (c.points.material as THREE.ShaderMaterial).uniforms;
    expect([u.form.value, u.reveal.value, u.revealing.value]).toEqual([0.5, 0.3, 1]);
    c.set(1, null, 2); expect(u.revealing.value).toBe(0);
    expect(u.scale.value).toBe(1);                                    // no scale given: unchanged
    c.set(1, null, 2, 3.4); expect(u.scale.value).toBe(3.4);
  });
  it('hologram material: a white scan band at scanY (off by default) for the x-ray review', () => {
    const m = hologramMaterial(null);
    expect(m.uniforms.scanY.value).toBeLessThan(-100);
    expect(m.fragmentShader).toContain('scanY');
  });
  it('hologram material: additive, reveal + cut uniforms', () => {
    const m = hologramMaterial(null);
    expect(m.blending).toBe(THREE.AdditiveBlending);
    expect(Object.keys(m.uniforms)).toEqual(expect.arrayContaining(['t', 'reveal', 'cut']));
  });
  it('hologram material: the x-ray scan band is pale teal, not white (hero polish 1)', () => {
    const m = hologramMaterial(null);
    const c = m.uniforms.bandCol.value as THREE.Color;
    expect(c.r).toBeLessThan(0.6 * c.g); expect(c.b).toBeLessThanOrEqual(c.g); expect(c.b).toBeGreaterThan(c.r);
    expect(m.fragmentShader).toMatch(/bandCol\s*\*\s*band/);
  });
  it('projector: beams are teal — dim at the eye, bright teal where they land, never near-white (hero polish 1)', () => {
    const p = makeProjector(EYES());
    p.beams(Array.from({ length: 8 }, (_, i) => new THREE.Vector3(Math.cos(i), 1, Math.sin(i))));
    const col = (p.root.children.find((o) => (o as THREE.LineSegments).isLineSegments) as THREE.LineSegments).geometry.getAttribute('color');
    for (let i = 0; i < col.count; i += 2) {
      const eye = [col.getX(i), col.getY(i), col.getZ(i)], land = [col.getX(i + 1), col.getY(i + 1), col.getZ(i + 1)];
      expect(land[0]).toBeLessThan(0.5 * land[1]);                    // teal: red well under green
      expect(land[2]).toBeGreaterThan(land[0]); expect(land[2]).toBeLessThanOrEqual(land[1]);
      expect(Math.min(...land) / Math.max(...land)).toBeLessThan(0.5); // not near-white
      expect(land[1]).toBeGreaterThan(eye[1]);                         // brighter where it lands
    }
    p.dispose();
  });
  it('projector: one glow per given eye, beams start at the eyes', () => {
    const eyes = EYES();
    const p = makeProjector(eyes);
    const glows = p.root.children.filter((o) => (o as THREE.Mesh).isMesh && !(o as THREE.Mesh).geometry.type.includes('Torus') && o.userData.eye);
    expect(glows).toHaveLength(4);
    p.beams([new THREE.Vector3(0, 1, 0)]);
    const pos = (p.root.children.find((o) => (o as THREE.LineSegments).isLineSegments) as THREE.LineSegments).geometry.getAttribute('position');
    expect(eyes.some((e) => Math.abs(pos.getX(0) - e.x) < 1e-6 && Math.abs(pos.getZ(0) - e.z) < 1e-6)).toBe(true);
    p.setEyes(eyes.map((e) => e.clone().setY(0.2))); expect(glows[0].position.y).toBeCloseTo(0.2 + 0.017);
    p.beams([new THREE.Vector3(0, 1, 0)]);
    expect(pos.getY(0)).toBeCloseTo(0.2 + 0.02);                       // beams now start at the moved eyes
    p.dispose();
  });
  it('projector: no eyes yet — beams and glow are harmless no-ops', () => {
    const p = makeProjector([]);
    expect(() => { p.beams([new THREE.Vector3(0, 1, 0)]); p.glow(1); p.glow(null); }).not.toThrow();
    p.dispose();
  });
  it('projector: the eyes pulse out of phase while projecting, dim otherwise', () => {
    const p = makeProjector(EYES());
    const glows = () => p.root.children.filter((o) => o.userData.eye).map((l) => ((l as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity);
    p.glow(null); expect(glows()).toEqual([0.25, 0.25, 0.25, 0.25]);
    p.glow(1.234); const a = glows();
    for (const o of a) { expect(o).toBeGreaterThanOrEqual(0.4); expect(o).toBeLessThanOrEqual(1); }
    expect(new Set(a).size).toBe(4);                                  // each eye on its own phase
    p.dispose();
  });
  it('projector: beams hidden without targets; ring hidden without a height', () => {
    const p = makeProjector(EYES()); p.beams(null); p.ring(null, 1, '#fff');
    expect(p.root.children.filter((o) => o.visible).length).toBe(4);   // the 4 eye glows only
    p.beams([new THREE.Vector3(0, 0.5, 0)]); p.ring(0.5, 0.3, '#60A5FA');
    expect(p.root.children.filter((o) => o.visible).length).toBeGreaterThan(4);
  });
  it('sparks: emit then fade out', () => {
    const s = makeSparks(50); s.emit(new THREE.Vector3(), 10); s.step(0.1);
    const a = s.points.geometry.getAttribute('a'); let live = 0; for (let i = 0; i < 50; i++) if (a.getX(i) > 0) live++;
    expect(live).toBe(10); s.step(2); live = 0; for (let i = 0; i < 50; i++) if (a.getX(i) > 0) live++; expect(live).toBe(0);
  });
  it('flame: hidden at thrust 0, visible above', () => {
    const f = makeFlame([{ pos: new THREE.Vector3(), r: 0.06 }]); f.set(0, 0); expect(f.root.children.every((c) => !c.visible || c.type === 'Points')).toBe(true);
    f.set(1, 0); expect(f.root.children.some((c) => c.visible && c.type === 'Mesh')).toBe(true);
  });
  it('aura: additive, no depth write, strength + time uniforms, guarded pow', () => {
    const m = auraMaterial();
    expect(m.blending).toBe(THREE.AdditiveBlending); expect(m.depthWrite).toBe(false);
    expect(Object.keys(m.uniforms)).toEqual(expect.arrayContaining(['t', 'strength']));
    expect(m.fragmentShader).not.toMatch(/pow\(\s*1\.?\s*-/);
  });
  it('aura: a warm golden halo — gold colour, wider shell, softer fresnel (hero polish 2)', () => {
    const m = auraMaterial();
    const c = m.uniforms.color.value as THREE.Color;
    expect(c.r).toBeGreaterThanOrEqual(c.g); expect(c.g).toBeGreaterThan(c.b); expect(c.b).toBeLessThan(0.6 * c.r);
    const off = Number(/normal \* ([\d.]+)/.exec(m.vertexShader)![1]);
    expect(off).toBeGreaterThanOrEqual(0.01); expect(off).toBeLessThanOrEqual(0.015);
    const exp = Number(/pow\(max\([^;]*\)\), ([\d.]+)\)/.exec(m.fragmentShader)![1]);
    expect(exp).toBeLessThan(2);
  });
  it('shaders never pow() a base that can go negative (NaN on the GPU; bloom smears it into flickering black boxes)', () => {
    const flame = makeFlame([{ pos: new THREE.Vector3(), r: 0.05 }]);
    const mats: THREE.ShaderMaterial[] = [hologramMaterial(null), makeCloud([box()], 100).points.material as THREE.ShaderMaterial, auraMaterial()];
    flame.root.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.ShaderMaterial | undefined; if (m?.isShaderMaterial) mats.push(m); });
    const safe = /^(max\(|clamp\(|\.5 \+ \.5\*sin\()/;
    for (const m of mats) for (const src of [m.vertexShader, m.fragmentShader])
      for (const [, base] of src.matchAll(/pow\(\s*([^,]*)/g)) expect(base, src).toMatch(safe);
  });
});

describe('gundam fx (spec §5, §6)', () => {
  const FEET = () => [-0.1, 0.1].map((x) => ({ pos: new THREE.Vector3(x, 0, 0), r: 0.055, main: false, len: 0.156 }));
  const conesOf = (f: ReturnType<typeof makeFlame>) => f.root.children.filter((c): c is THREE.Mesh => (c as THREE.Mesh).isMesh && (c as THREE.Mesh).geometry instanceof THREE.ConeGeometry);
  it('feet flames: each foot a white-core double cone of its own length, stopped at the pad', () => {
    const f = makeFlame(FEET()); expect(conesOf(f)).toHaveLength(4);
    f.set(1, 0, 1);                                                   // pad far below: the full per-jet length
    expect(Math.max(...conesOf(f).map((c) => c.scale.y))).toBeGreaterThan(0.13);
    f.set(1, 0.1, 0.05);                                              // pad 0.05 below the feet: never pokes through it
    for (const c of conesOf(f)) expect(c.scale.y).toBeLessThanOrEqual(0.05 + 1e-9);
  });
  it('feet flames: dust from every foot at pad level; a flickering glow disc on the pad under each foot', () => {
    const f = makeFlame(FEET()); for (let i = 0; i < 10; i++) f.set(0.9, i / 60, 0.12);
    const smoke = f.root.children.filter((c): c is THREE.Points => (c as THREE.Points).isPoints).find((p) => p.geometry.getAttribute('alpha'))!;
    const pos = smoke.geometry.getAttribute('position'), a = smoke.geometry.getAttribute('alpha'), live: THREE.Vector3[] = [];
    for (let i = 0; i < a.count; i++) if (a.getX(i) > 0) live.push(new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)));
    expect(live.some((p) => p.x < 0)).toBe(true); expect(live.some((p) => p.x > 0)).toBe(true);
    expect(Math.min(...live.map((p) => p.y))).toBeCloseTo(-0.12, 2);
    const discs = f.root.children.filter((c): c is THREE.Mesh => (c as THREE.Mesh).isMesh && (c as THREE.Mesh).geometry instanceof THREE.CircleGeometry);
    expect(discs).toHaveLength(2);
    for (const d of discs) { expect(d.visible).toBe(true); expect(d.position.y).toBeCloseTo(-0.12, 2); expect((d.material as THREE.Material).blending).toBe(THREE.AdditiveBlending); }
    f.set(0, 1, 0.12); for (const d of discs) expect(d.visible).toBe(false);
  });
  it('no jets → an empty flame that still takes set()', () => {
    const f = makeFlame([]); expect(() => f.set(0.3, 1)).not.toThrow(); f.dispose();
  });
  it('warm beams: the work projector colours its beams warm, not teal', () => {
    const p = makeProjector([new THREE.Vector3(0, 0, 0)], WARM_BEAM);
    p.beams([new THREE.Vector3(0, 1, 0)]);
    const lines = p.root.children.find((c) => (c as THREE.LineSegments).isLineSegments) as THREE.LineSegments;
    const col = lines.geometry.getAttribute('color').array as Float32Array;
    expect(col[3]).toBeGreaterThan(col[5]);                      // landing end: red > blue (yellowish)
  });
});


describe('projector rings (parallel tasks §4.2)', () => {
  const ringsOf = (root: THREE.Object3D) => { const out: THREE.Mesh[] = []; root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry instanceof THREE.TorusGeometry && m.visible) out.push(m); }); return out; };
  it('one ring per entry, at its own x / z; ring() is one centred entry', () => {
    const p = makeProjector([new THREE.Vector3(1, 0, 0)]);
    p.rings([{ x: -0.3, z: 0, y: 0.2, radius: 0.1, color: '#FB923C' }, { x: 0.3, z: 0, y: 0.4, radius: 0.12, color: '#60A5FA' }]);
    expect(ringsOf(p.root).map((m) => [m.position.x, m.position.y])).toEqual([[-0.3, 0.2], [0.3, 0.4]]);
    p.ring(0.5, 0.2, '#60A5FA');
    expect(ringsOf(p.root).map((m) => [m.position.x, m.position.y])).toEqual([[0, 0.5]]);
    p.rings([]); expect(ringsOf(p.root)).toHaveLength(0);
  });
});
