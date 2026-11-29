import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';

const loads = vi.fn();
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class { setMeshoptDecoder() { return this; } loadAsync(url: string) { loads(url); const s = new THREE.Group(); s.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map: new THREE.Texture() }))); return Promise.resolve({ scene: s, animations: [] }); } },
}));
vi.mock('three/examples/jsm/libs/meshopt_decoder.module.js', () => ({ MeshoptDecoder: {} }));

describe('assets: a disposed world drops the page-wide cache (final review #3)', () => {
  it('releaseAssets disposes every geometry / material / texture and the next load is fresh', async () => {
    const { loadAssets, releaseAssets } = await import('../src/three/assets.ts');
    const a = await loadAssets();
    expect(await loadAssets()).toBe(a);                               // cached while a world uses it
    const mesh = a.model.scene.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    const geo = vi.fn(), mat = vi.fn(), tex = vi.fn();
    mesh.geometry.addEventListener('dispose', geo); mesh.material.addEventListener('dispose', mat); mesh.material.map!.addEventListener('dispose', tex);
    releaseAssets();
    expect([geo, mat, tex].map((f) => f.mock.calls.length)).toEqual([1, 1, 1]);
    loads.mockClear();
    const b = await loadAssets();
    expect(b).not.toBe(a); expect(loads).toHaveBeenCalledTimes(4);
  });
  it('loads per hero: rocket = rocket + arm, gundam = gundam + drone; release only frees the given set', async () => {
    const { loadAssets, releaseAssets } = await import('../src/three/assets.ts');
    releaseAssets(); loads.mockClear();
    const r = await loadAssets('rocket');
    expect(loads.mock.calls.map((c) => c[0]).sort()).toEqual(['/3d/arm.glb', '/3d/engineer.glb', '/3d/rocket.glb', '/3d/tower.glb']);
    loads.mockClear();
    const g = await loadAssets('gundam');
    expect(g).not.toBe(r); expect(g.hero).toBe('gundam');
    expect(loads.mock.calls.map((c) => c[0]).sort()).toEqual(['/3d/drone.glb', '/3d/engineer.glb', '/3d/gundam.glb', '/3d/tower.glb']);
    const geo = vi.fn(); (g.model.scene.children[0] as THREE.Mesh).geometry.addEventListener('dispose', geo);
    releaseAssets(r);                                                 // the old world going away must not free the new set
    expect(geo).not.toHaveBeenCalled();
    expect(await loadAssets('gundam')).toBe(g);
  });
  it('every registry hero loads its own model and crew', async () => {
    const { loadAssets, releaseAssets } = await import('../src/three/assets.ts');
    const { HEROES } = await import('../src/three/heroes.ts');
    for (const h of HEROES) {
      releaseAssets(); loads.mockClear();
      await loadAssets(h.key);
      expect(loads.mock.calls.map((c) => c[0]).sort()).toEqual([h.crewModel, '/3d/engineer.glb', h.model, '/3d/tower.glb'].sort());
    }
  });
});
