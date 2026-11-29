import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type * as THREE from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { ASSET_URL } from './rig.ts';
import { HEROES, heroOf, type HeroKey } from './heroes.ts';

export interface Assets { hero: HeroKey; model: GLTF; crew: GLTF; engineer: GLTF; tower: GLTF }
let cached: { hero: HeroKey; p: Promise<Assets>; a?: Assets } | null = null;
let loaded: Assets | null = null;
/** The hero's models (spec §3), loaded once per page and hero; a failure rejects so the shell can fall back to 2D. */
export function loadAssets(hero: HeroKey = HEROES[0].key): Promise<Assets> {
  if (cached?.hero === hero) return cached.p;
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const one = (url: string) => loader.loadAsync(url);
  const p: Promise<Assets> = Promise.all([one(heroOf(hero).model), one(ASSET_URL.engineer), one(ASSET_URL.tower), one(heroOf(hero).crewModel)])
    .then(([model, engineer, tower, crew]) => { const a = (loaded = { hero, model, engineer, tower, crew }); if (cached?.p === p) cached.a = a; return a; })
    .catch((e) => { if (cached?.p === p) cached = null; throw e; });
  cached = { hero, p };
  return p;
}

/**
 * A world is going away: free its models' geometry / materials / textures (three hangs dispose listeners that close
 * over the renderer on each of them) — `a`, by default the cached set. The cache is dropped only if it holds `a`, so an
 * old world going away never frees (or forgets) a newer world's set, and the next world loads fresh copies.
 */
export function releaseAssets(a: Assets | null = loaded): void {
  if (!a) return;
  if (loaded === a) loaded = null;
  if (cached?.a === a) cached = null;                                // an in-flight load of another set survives
  const done = new Set<{ dispose(): void }>();
  const free = (x: { dispose(): void } | null | undefined) => { if (x && !done.has(x)) { done.add(x); x.dispose(); } };
  for (const g of [a.model, a.engineer, a.tower, a.crew]) g.scene.traverse((o) => {
    const m = o as THREE.Mesh;
    free(m.geometry as THREE.BufferGeometry | undefined);
    for (const mat of m.material ? ([] as THREE.Material[]).concat(m.material) : []) {
      for (const v of Object.values(mat)) if ((v as THREE.Texture | null)?.isTexture) free(v as THREE.Texture);
      free(mat);
    }
  });
}
