import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { makeRocket, rocketGroups } from '../src/three/actors/rocket.ts';
import { template } from './helpers/three-fakes.ts';
import { EMISSIVE } from '../src/three/look.ts';


describe('rocket actor', () => {
  it('glow: only the final look carries the aura; strength 0 hides it', () => {
    const r = makeRocket(template()); r.setParts(2); r.look('all', 'final');
    r.glow(1, 1);
    const auras: THREE.Mesh[] = []; r.part(1).traverse((o) => { if (o.userData.aura) auras.push(o as THREE.Mesh); });
    expect(auras.length).toBeGreaterThan(0);
    expect(auras.every((a) => a.parent?.userData.look === 'final')).toBe(true);
    expect((auras[0].material as THREE.ShaderMaterial).uniforms.strength.value).toBe(1);
    r.glow(1, 0); expect(auras.every((a) => !a.visible)).toBe(true);
    r.glow(1, 1);
    const vis = (i: number) => { const l: THREE.Mesh[] = []; r.part(i).traverse((o) => { if (o.userData.aura) l.push(o as THREE.Mesh); }); return l; };
    expect(vis(2).every((a) => !a.visible)).toBe(true);
    r.glow('all', 1); expect(vis(1).some((a) => a.visible)).toBe(true); expect(vis(2).some((a) => a.visible)).toBe(true);
    r.tick(2.5); expect([...vis(1), ...vis(2)].every((a) => (a.material as THREE.ShaderMaterial).uniforms.t.value === 2.5)).toBe(true);
    r.glow('all', 1); r.glow(1, 0);
    r.look(1, 'holo'); let shown = 0; r.part(1).traverse((o) => { if (o.userData.aura && o.visible && o.parent?.parent) shown++; }); expect(shown).toBe(0);
  });
  it('rivets join the body group at their height', () => {
    const r = rocketGroups(template());
    expect(r.groups).toHaveLength(14);
    const upper = r.groups.find((g) => g.includes(1))!;
    expect(upper).toContain(30);
  });
  it('setParts(n) splits into n parts covering every mesh once', () => {
    const a = makeRocket(template());
    for (const n of [1, 3, 14, 20]) {
      a.setParts(n);
      const seen = new Set<string>();
      for (let i = 1; i <= Math.min(n, 45); i++) a.part(i).traverse((o) => { if ((o as THREE.Mesh).isMesh && !o.userData.aura) seen.add(o.name); });
      expect(seen.size).toBe(a.meshes.length);
    }
  });
  it('look() swaps materials; clip shows two looks split at y', () => {
    const a = makeRocket(template()); a.setParts(2);
    a.look('all', 'holo');
    a.part(1).traverse((o) => { if ((o as THREE.Mesh).isMesh) expect(o.userData.look).toBe('holo'); });
    a.look(1, 'final', { below: 'clay', y01: 0.3 });
    const visible = new Set<string>(); a.part(1).traverse((o) => { if ((o as THREE.Mesh).isMesh && o.visible) visible.add(String(o.userData.look)); });
    expect(visible).toEqual(new Set(['final', 'clay']));
  });
  it('lit(): emissive from each look\'s own map / colour, rocket level by default, per part; no wire look (hero polish 5, 7)', () => {
    const tpl = template(); const a = makeRocket(tpl); a.setParts(2);
    const looks = (i: number) => { const out: Record<string, THREE.MeshStandardMaterial[]> = {}; a.part(i).traverse((o) => { const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial; if ((o as THREE.Mesh).isMesh && m.isMeshStandardMaterial) (out[o.userData.look] ??= []).push(m); }); return out; };
    a.look(1, 'final', { below: 'clay', y01: 0.5 });
    const l = looks(1);
    for (const m of [...l.final, ...l.clay]) { expect(m.emissiveIntensity).toBeCloseTo(EMISSIVE.rocket); expect(m.emissive.getHex()).not.toBe(0); }
    a.lit(1, EMISSIVE.item);
    for (const m of Object.values(looks(1)).flat()) expect(m.emissiveIntensity).toBeCloseTo(EMISSIVE.item);
    a.look(2, 'final'); for (const m of looks(2).final) expect(m.emissiveIntensity).toBeCloseTo(EMISSIVE.rocket);
    a.lit('all', 0.2); for (const m of [...looks(1).final, ...looks(2).final]) expect(m.emissiveIntensity).toBeCloseTo(0.2);
    tpl.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined; if (m?.isMeshStandardMaterial) { expect(m.emissiveIntensity).toBe(1); expect(m.emissive.getHex()).toBe(0); } });
    let wire = false; a.root.traverse((o) => { if (o.userData.look === 'wire' || ((o as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined)?.wireframe) wire = true; });
    a.look('all', 'final'); expect(wire).toBe(false);
  });
  it('nozzles: the main nozzle + 4 thrusters', () => expect(makeRocket(template()).nozzles()).toHaveLength(5));
  it('clip survives setParts and follows the part', () => {
    const a = makeRocket(template()); a.setParts(2);
    a.look(1, 'final', { below: 'clay', y01: 0.5 });
    a.setParts(2); a.update();
    const vis = new Set<string>(); let clay: THREE.Mesh | undefined;
    a.part(1).traverse((o) => { if ((o as THREE.Mesh).isMesh && o.visible) { vis.add(String(o.userData.look)); if (o.userData.look === 'clay') clay = o as THREE.Mesh; } });
    expect(vis).toEqual(new Set(['final', 'clay']));
    const c0 = (clay!.material as THREE.MeshStandardMaterial).clippingPlanes![0].constant;
    expect(c0).not.toBe(0);
    a.part(1).position.y += 1; a.update();
    expect((clay!.material as THREE.MeshStandardMaterial).clippingPlanes![0].constant).toBeCloseTo(c0 + 1);
  });
  it('reveal is owned by the actor', () => {
    const a = makeRocket(template()); a.setParts(2);
    const box = new THREE.Box3().setFromObject(template());
    a.reveal(0.5); a.update();
    const holos: THREE.ShaderMaterial[] = [];
    a.part(1).traverse(() => {}); a.look('all', 'holo');
    a.root.traverse((o) => { if ((o as THREE.Mesh).isMesh) holos.push((o as THREE.Mesh).material as THREE.ShaderMaterial); });
    for (const m of holos) expect(m.uniforms.reveal.value).toBeCloseTo(box.min.y + 0.5 * (box.max.y - box.min.y));
    a.look('all', 'holo');
    for (const m of holos) expect(m.uniforms.reveal.value).toBeCloseTo(box.min.y + 0.5 * (box.max.y - box.min.y));
  });
  it('chunkOf is equal for tasks sharing a part', () => {
    const a = makeRocket(template()); a.setParts(27);
    const c = Array.from({ length: 27 }, (_, i) => a.chunkOf(i + 1));
    expect(new Set(c).size).toBe(23);
    expect(a.part(1)).toBe(a.part(2));
    expect(a.chunkOf(1)).toBe(a.chunkOf(2));
  });
});
