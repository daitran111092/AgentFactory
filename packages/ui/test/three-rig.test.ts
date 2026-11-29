import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { ARM, ENGINEER_CLIPS, ROCKET_ORDER, ROCKET_NOZZLE, ROCKET_THRUSTERS, TOWER } from '../src/three/rig.ts';
import { HEROES } from '../src/three/heroes.ts';
import { makeHero } from '../src/three/actors/rocket.ts';

function names(file: string): { nodes: Set<string>; clips: string[] } {
  const b = readFileSync(fileURLToPath(new URL('../public/3d/' + file, import.meta.url)));
  const json = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString('utf8'));
  return { nodes: new Set((json.nodes ?? []).map((n: { name?: string }) => n.name)), clips: (json.animations ?? []).map((a: { name: string }) => a.name) };
}
const part = (n: number) => `tripo_part_${n}`;

describe('rig table matches the committed assets', () => {
  it('rocket: every ordered part exists, no part twice, nozzle and thrusters included', () => {
    const { nodes } = names('rocket.glb'); const flat = ROCKET_ORDER.flat();
    for (const n of flat) expect(nodes.has(part(n)), part(n)).toBe(true);
    expect(new Set(flat).size).toBe(flat.length);
    expect(flat).toContain(ROCKET_NOZZLE);
    for (const n of ROCKET_THRUSTERS) expect(flat).toContain(n);
  });
  it('tower: pad, crane, hose, connector, tank exist', () => {
    const { nodes } = names('tower.glb');
    for (const n of [TOWER.pad, TOWER.ring, TOWER.crane, TOWER.hose, TOWER.connector, TOWER.tank, ...TOWER.decks]) expect(nodes.has(part(n)), part(n)).toBe(true);
  });
  it('arm: joint groups are disjoint and exist', () => {
    const { nodes } = names('arm.glb'); const all = [...ARM.turret, ...ARM.lower, ...ARM.upper, ...ARM.fore];
    expect(new Set(all).size).toBe(all.length);
    for (const n of all) expect(nodes.has(part(n)), part(n)).toBe(true);
  });
  it('engineer: the four clips survived compression', () => {
    const { clips } = names('engineer.glb');
    for (const c of Object.values(ENGINEER_CLIPS)) expect(clips).toContain(c);
  });
  it('gundam: 70+ tripo parts survived compression; drone: one mesh', () => {
    const { nodes } = names('gundam.glb');
    expect([...nodes].filter((n) => /^tripo_part_\d+$/.test(n)).length).toBeGreaterThanOrEqual(70);
    const b = readFileSync(fileURLToPath(new URL('../public/3d/drone.glb', import.meta.url)));
    const json = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString('utf8'));
    expect(json.meshes.length).toBe(1);
  });
});

describe('every hero in the registry has a usable model (spec §5)', () => {
  for (const h of HEROES) it(`${h.key}: GLB present with parts; ordered parts exist; feet heroes get two foot jets`, async () => {
    const file = fileURLToPath(new URL('../public' + h.model, import.meta.url));
    const { nodes } = names(h.model.replace('/3d/', ''));
    expect([...nodes].filter((n) => /^tripo_part_\d+$/.test(n)).length).toBeGreaterThan(10);
    if (Array.isArray(h.order)) for (const n of h.order.flat()) expect(nodes.has(`tripo_part_${n}`)).toBe(true);
    if (h.jets.kind === 'feet') {
      const gltf = await loadGlb(file);
      const j = makeHero(gltf.scene, h).jets();
      expect(j).toHaveLength(2);
      for (const p of j) expect(p.pos.y).toBeLessThan(0.05);
      expect(Math.sign(j[0].pos.x)).not.toBe(Math.sign(j[1].pos.x));
    }
  });
});

/** GLTFLoader + MeshoptDecoder over the file bytes, textures stripped first (node has no Image to decode WebP). */
async function loadGlb(file: string): Promise<GLTF> {
  await MeshoptDecoder.ready;
  const buf = untextured(new Uint8Array(readFileSync(file))); const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  return new Promise((res, rej) => loader.parse(buf.buffer as ArrayBuffer, '', res, rej));
}
/** The GLB with images / textures / material texture refs removed from its JSON chunk; the BIN chunk is kept as is.
 *  Plain Uint8Array / DataView (no Buffer ops): @types/node 20 and 24 type Buffer differently against TS 5.9's lib. */
function untextured(b: Uint8Array): Uint8Array {
  const jsonLen = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(b.subarray(20, 20 + jsonLen)));
  const drop = (o: Record<string, unknown>) => { for (const k of Object.keys(o)) if (k.endsWith('Texture')) delete o[k]; else if (o[k] && typeof o[k] === 'object') drop(o[k] as Record<string, unknown>); };
  for (const m of json.materials ?? []) drop(m);
  delete json.images; delete json.textures; delete json.samplers;
  for (const k of ['extensionsUsed', 'extensionsRequired']) if (json[k]) json[k] = json[k].filter((e: string) => e !== 'EXT_texture_webp');
  const raw = new TextEncoder().encode(JSON.stringify(json)), textLen = raw.length + ((4 - (raw.length % 4)) % 4), rest = b.subarray(20 + jsonLen);
  const out = new Uint8Array(20 + textLen + rest.length); out.fill(0x20, 20, 20 + textLen); out.set(raw, 20); out.set(rest, 20 + textLen);
  const h = new DataView(out.buffer);
  h.setUint32(0, 0x46546c67, true); h.setUint32(4, 2, true); h.setUint32(8, out.length, true); h.setUint32(12, textLen, true); h.setUint32(16, 0x4e4f534a, true);
  return out;
}
