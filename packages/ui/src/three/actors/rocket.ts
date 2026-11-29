// Rocket actor (spec §5): the Tripo rocket as N task-sized parts, five looks per mesh, clip split, grid + home slots.
// Everything lives in the rocket's MODEL space (root-local). The director parents `root` under a stage root at
// y = 0 during hologram scenes. Clip planes (world-space for standard materials) and hologram `reveal`/`cut`
// are derived from the part/root world matrices in update(), so parts may move while clipped.
import * as THREE from 'three';
import { HERO_PROFILE, type HeroProfile } from '../heroes.ts';
import { splitParts } from '../parts.ts';
import { hologramMaterial } from '../fx/hologram.ts';
import type { FlameJet } from '../fx/flame.ts';
import { auraMaterial } from '../fx/aura.ts';
import { EMISSIVE, selfLit } from '../look.ts';

export type Look = 'holo' | 'clay' | 'rough' | 'final';
export interface RocketGroups { groups: number[][]; tris: Map<number, number> }
export type Jet = FlameJet;
export interface RocketActor {
  root: THREE.Group; meshes: THREE.Mesh[];
  setParts(n: number): void;
  part(i: number): THREE.Group;
  /** `clip.y01` = weld line as a fraction of THAT part's own height (assembled box bottom to top); resolved to world space by update(). */
  look(i: number | 'all', look: Look, clip?: { below: Look; y01: number }): void;
  /** Whole-rocket hologram scan line as a fraction of the assembled rocket height; null = fully shown. Applied by update(). */
  reveal(y01: number | null): void;
  /** Call once per frame after positioning part groups: syncs clip planes, hologram `cut` and `reveal` to the current world matrices. */
  update(): void;
  /** Index of the chunk task i maps to; equal for tasks sharing a group (n > part count). Callers moving parts dedupe by it. */
  chunkOf(i: number): number;
  /** Task slots of the current split (setParts' n; before any plan, one per part group). */
  slots(): number;
  homeOf(i: number): THREE.Vector3;
  /** Aura on finished parts (final look only): 0 hides, 1 breathing glow, up to 3 the flash right after a part is done. */
  glow(i: number | 'all', strength: number): void;
  /** Self-lit level (emissive intensity) of a part's / every part's clay, rough and final looks; EMISSIVE.rocket by default. */
  lit(i: number | 'all', intensity: number): void;
  /** Advances the aura time uniform. */
  tick(t: number): void;
  /** Where flame comes out, in hero space: the rocket's nozzle + thrusters, or the Gundam's two feet ([] if not found). */
  jets(): Jet[];
  /** Old name of jets(). */
  nozzles(): Jet[];
  dispose(): void;
}

const LOOKS: Look[] = ['holo', 'clay', 'rough', 'final'];
const partNo = (name: string): number => { const m = /(\d+)$/.exec(name); return m ? Number(m[1]) : NaN; };
const triCount = (g: THREE.BufferGeometry): number => (g.index ? g.index.count : g.getAttribute('position').count) / 3;
/** The hero turn (profile yaw) as a matrix; null for yaw 0 so the rocket keeps its exact numbers (no identity multiply). */
const yawOf = (p: HeroProfile): THREE.Matrix4 | null => (p.yaw ? new THREE.Matrix4().makeRotationY(p.yaw) : null);
/** A template mesh's world matrix in hero space (the yaw applied on top). */
const heroMatrix = (m: THREE.Mesh, yaw: THREE.Matrix4 | null): THREE.Matrix4 => (yaw ? yaw.clone().multiply(m.matrixWorld) : m.matrixWorld.clone());
const heroBox = (m: THREE.Mesh, yaw: THREE.Matrix4 | null): THREE.Box3 => {
  if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
  return m.geometry.boundingBox!.clone().applyMatrix4(heroMatrix(m, yaw));
};
/** Back gear (swords / gun / wings): centre behind gear.backZ, or wider than gear.wideSpan (hero space); no gear ⇒ nothing is back. */
const isBack = (b: THREE.Box3, gear: HeroProfile['gear']): boolean => !!gear && ((b.min.z + b.max.z) / 2 < gear.backZ || Math.max(b.max.x - b.min.x, b.max.z - b.min.z) > gear.wideSpan);
function sourceMeshes(template: THREE.Object3D): Map<number, THREE.Mesh> {
  template.updateMatrixWorld(true);
  const out = new Map<number, THREE.Mesh>();
  template.traverse((o) => { if ((o as THREE.Mesh).isMesh) { const n = partNo(o.name); if (!Number.isNaN(n)) out.set(n, o as THREE.Mesh); } });
  return out;
}

/**
 * Build groups in assembly order (spec §4).
 * - `order` array (rocket): those groups; small parts (< smallMaxTris tris, not listed) join the body group whose height
 *   band holds them (else nearest); larger unlisted meshes, and small ones when there are no body groups, are ignored.
 * - `'byHeight'` (gundam): one group per core part sorted by bottom y, then back gear (also by bottom y); small parts
 *   join the core group whose height band is nearest their centre (first wins ties), else become their own group at the end.
 */
export function heroGroups(template: THREE.Object3D, profile: HeroProfile): RocketGroups {
  const src = sourceMeshes(template);
  const tris = new Map<number, number>();
  for (const [n, m] of src) tris.set(n, triCount(m.geometry));
  const yaw = yawOf(profile);
  const dist = (y: number, b: { min: number; max: number }) => (y < b.min ? b.min - y : y > b.max ? y - b.max : 0);
  if (profile.order !== 'byHeight') {
    const core = new Set(profile.order.flat());
    const groups = profile.order.map((g) => g.filter((n) => src.has(n)));
    const bands = (profile.bodyGroups ?? []).map((gi) => {
      const b = new THREE.Box3();
      for (const n of groups[gi]) b.union(heroBox(src.get(n)!, yaw));
      return { gi, min: b.min.y, max: b.max.y };
    });
    if (!bands.length) return { groups, tris };
    const rivets = [...src].filter(([n, m]) => !core.has(n) && triCount(m.geometry) < profile.smallMaxTris).sort((a, b) => a[0] - b[0]);
    for (const [n, m] of rivets) {
      const y = heroBox(m, yaw).getCenter(new THREE.Vector3()).y;
      const best = bands.reduce((p, b) => (dist(y, b) < dist(y, p) ? b : p));
      groups[best.gi].push(n);
    }
    return { groups, tris };
  }
  const boxes = new Map<number, THREE.Box3>();
  for (const [n, m] of src) boxes.set(n, heroBox(m, yaw));
  const core: number[] = [], back: number[] = [], small: number[] = [];
  for (const n of [...src.keys()].sort((a, b) => a - b)) {
    if (isBack(boxes.get(n)!, profile.gear)) back.push(n);
    else if (tris.get(n)! < profile.smallMaxTris) small.push(n);
    else core.push(n);
  }
  const byBottom = (a: number, b: number) => boxes.get(a)!.min.y - boxes.get(b)!.min.y || a - b;
  core.sort(byBottom); back.sort(byBottom);
  const groups = [...core.map((n) => [n]), ...back.map((n) => [n])];
  const extra: number[][] = [];
  for (const n of small) {
    if (!core.length) { extra.push([n]); continue; }
    const y = boxes.get(n)!.getCenter(new THREE.Vector3()).y;
    let best = 0, bestD = Infinity;
    core.forEach((c, i) => { const b = boxes.get(c)!; const d = dist(y, { min: b.min.y, max: b.max.y }); if (d < bestD) { best = i; bestD = d; } });
    groups[best].push(n);
  }
  return { groups: [...groups, ...extra], tris };
}

/** 14 groups in assembly order; rivets (< RIVET_MAX_TRIS tris, not core) join the body group whose height band holds them (else nearest). Larger non-core meshes are ignored. */
export function rocketGroups(template: THREE.Object3D): RocketGroups { return heroGroups(template, HERO_PROFILE.rocket); }

interface Entry {
  part: number; base: THREE.Matrix4; box: THREE.Box3; clones: Record<Look, THREE.Mesh>; aura: THREE.Mesh; lit: THREE.MeshStandardMaterial[];
  look: Look; clip?: { below: Look; y01: number }; group?: THREE.Group;
}
interface PartGroup { group: THREE.Group; home: THREE.Vector3; box: THREE.Box3; entries: Entry[]; planes: { below: THREE.Plane; top: THREE.Plane } }

export function makeHero(template: THREE.Object3D, profile: HeroProfile): RocketActor {
  const { groups, tris } = heroGroups(template, profile);
  const yaw = yawOf(profile);
  const src = sourceMeshes(template);
  const root = new THREE.Group(); root.name = 'rocket';
  const created: THREE.Material[] = [];
  const track = <T extends THREE.Material>(m: T): T => { created.push(m); return m; };
  const entries = new Map<number, Entry>();
  for (const n of groups.flat()) {
    const s = src.get(n)!;
    const orig = (Array.isArray(s.material) ? s.material[0] : s.material) as THREE.Material & { map?: THREE.Texture | null };
    const map = orig.map ?? null;
    const mats: Record<Look, THREE.Material> = {
      holo: hologramMaterial(map),
      clay: selfLit(new THREE.MeshStandardMaterial({ color: '#b9c2d3', roughness: 0.85 }), EMISSIVE.rocket),
      rough: selfLit(new THREE.MeshStandardMaterial({ map, color: '#a9a9b4', roughness: 1, flatShading: true }), EMISSIVE.rocket),
      final: selfLit(orig.clone(), EMISSIVE.rocket),                // owned clone: the template's material is never touched
    };
    const clones = {} as Record<Look, THREE.Mesh>;
    for (const l of LOOKS) {
      const m = new THREE.Mesh(s.geometry, track(mats[l])); // geometry shared with the template, never disposed here
      m.name = s.name; m.userData.look = l; clones[l] = m;
    }
    const aura = new THREE.Mesh(s.geometry, track(auraMaterial())); aura.userData.aura = true; aura.visible = false; clones.final.add(aura);
    const lit = [mats.clay, mats.rough, mats.final].filter((m) => (m as THREE.MeshStandardMaterial).emissive) as THREE.MeshStandardMaterial[];
    entries.set(n, { part: n, base: heroMatrix(s, yaw), box: heroBox(s, yaw), clones, aura, lit, look: 'final' });
  }
  const meshes = [...entries.values()].map((e) => e.clones.final);

  let pgs: PartGroup[] = [];
  let taskGroup: PartGroup[] = [];
  let count = 1;

  const apply = (pg: PartGroup, e: Entry): void => {
    const want = e.clip ? [e.look, e.clip.below] : [e.look];
    for (const l of LOOKS) {
      const m = e.clones[l]; const mat = m.material as THREE.Material & { clippingPlanes?: THREE.Plane[] | null };
      if (mat instanceof THREE.ShaderMaterial) mat.uniforms.cut.value = -10; else mat.clippingPlanes = null; // reveal is owned by update()
      if (want.includes(l)) { if (m.parent !== pg.group) pg.group.add(m); m.visible = true; } else pg.group.remove(m);
    }
    if (!e.clip) return;
    const [top, below] = [e.clones[e.look].material, e.clones[e.clip.below].material] as THREE.Material[];
    if (!(top instanceof THREE.ShaderMaterial)) (top as THREE.MeshBasicMaterial).clippingPlanes = [pg.planes.top];
    if (!(below instanceof THREE.ShaderMaterial)) (below as THREE.MeshBasicMaterial).clippingPlanes = [pg.planes.below];
  };

  const rocketBox = new THREE.Box3(); for (const e of entries.values()) rocketBox.union(e.box);
  let revealY01: number | null = null;
  const tmp = new THREE.Vector3();
  const update = (): void => {
    root.updateWorldMatrix(true, false);
    const reveal = revealY01 === null ? 1000 : tmp.set(0, rocketBox.min.y + revealY01 * (rocketBox.max.y - rocketBox.min.y), 0).applyMatrix4(root.matrixWorld).y;
    for (const pg of pgs) {
      pg.group.updateWorldMatrix(true, false);
      const h = pg.box.max.y - pg.box.min.y;
      for (const e of pg.entries) {
        (e.clones.holo.material as THREE.ShaderMaterial).uniforms.reveal.value = reveal;
        if (!e.clip) continue;
        // World y of this part's weld line: the group pivot is the box centre, so local y = (y01 - 0.5) * height (scale/rotation via matrixWorld).
        const wy = tmp.set(0, (e.clip.y01 - 0.5) * h, 0).applyMatrix4(pg.group.matrixWorld).y;
        pg.planes.below.constant = wy; pg.planes.top.constant = -wy;
        const top = e.clones[e.look].material, below = e.clones[e.clip.below].material;
        if (top instanceof THREE.ShaderMaterial) top.uniforms.cut.value = wy;
        if (below instanceof THREE.ShaderMaterial) below.uniforms.reveal.value = Math.min(reveal, wy);
      }
    }
  };

  const setParts = (n: number): void => {
    for (const pg of pgs) root.remove(pg.group);
    for (const e of entries.values()) for (const l of LOOKS) e.clones[l].removeFromParent();
    count = Math.max(1, Math.floor(n));
    const byKey = new Map<string, PartGroup>();
    pgs = []; taskGroup = [];
    for (const run of splitParts(groups, (p) => tris.get(p) ?? 0, count)) {
      const key = run.join(',');
      let pg = byKey.get(key);
      if (!pg) {
        const list = run.map((p) => entries.get(p)!);
        const box = new THREE.Box3(); for (const e of list) box.union(e.box);
        const home = box.getCenter(new THREE.Vector3());
        const group = new THREE.Group(); group.name = `part-${key}`; group.position.copy(home);
        const inv = new THREE.Matrix4().makeTranslation(-home.x, -home.y, -home.z);
        for (const e of list) {
          const local = inv.clone().multiply(e.base);
          for (const l of LOOKS) { const m = e.clones[l]; local.decompose(m.position, m.quaternion, m.scale); m.updateMatrix(); }
        }
        pg = { group, home, box, entries: list, planes: { below: new THREE.Plane(new THREE.Vector3(0, -1, 0), 0), top: new THREE.Plane(new THREE.Vector3(0, 1, 0), 0) } };
        byKey.set(key, pg); pgs.push(pg); root.add(group);
        for (const e of list) { e.group = group; apply(pg, e); }
      }
      taskGroup.push(pg);
    }
    update();
  };

  const look = (i: number | 'all', l: Look, clip?: { below: Look; y01: number }): void => {
    const targets = i === 'all' ? pgs : [taskGroup[i - 1]].filter(Boolean);
    for (const pg of targets) {
      for (const e of pg.entries) { e.look = l; e.clip = clip && clip.below !== l ? { ...clip } : undefined; apply(pg, e); }
    }
    update();
  };

  const bottomCentre = (p: number): THREE.Vector3 | null => { if (!entries.has(p)) return null; const b = entries.get(p)!.box; return new THREE.Vector3((b.min.x + b.max.x) / 2, b.min.y, (b.min.z + b.max.z) / 2); };
  setParts(groups.length);

  const jets = (): Jet[] => {
    const j = profile.jets;
    if (j.kind === 'nozzles') {
      return [{ p: j.main, r: 0.06 }, ...j.thrusters.map((p) => ({ p, r: 0.02 }))]
        .flatMap(({ p, r }) => { const pos = bottomCentre(p); return pos ? [{ pos, r }] : []; });
    }
    // Feet: among the non-back entries near the bottom, the lowest one on each side of the axis (left first).
    const body = [...entries.values()].filter((e) => !isBack(e.box, profile.gear));
    if (!body.length) return [];
    const minY = Math.min(...body.map((e) => e.box.min.y));
    const low = minY + j.band * (rocketBox.max.y - rocketBox.min.y);
    const foot = (side: -1 | 1): Entry | undefined => body
      .filter((e) => { const cx = (e.box.min.x + e.box.max.x) / 2; return e.box.min.y < low && Math.abs(cx) >= 0.02 && Math.sign(cx) === side; })
      .reduce<Entry | undefined>((p, e) => (!p || e.box.min.y < p.box.min.y ? e : p), undefined);
    const feet = [foot(-1), foot(1)];
    if (!feet[0] || !feet[1]) return [];
    return feet.map((e) => { const b = e!.box; return { pos: new THREE.Vector3((b.min.x + b.max.x) / 2, b.min.y, (b.min.z + b.max.z) / 2), r: j.r, main: false, len: j.len }; });
  };

  return {
    root, meshes, setParts, update,
    reveal: (y01) => { revealY01 = y01; update(); },
    slots: () => count,
    chunkOf: (i) => pgs.indexOf(taskGroup[Math.min(Math.max(i, 1), count) - 1]),
    /** 1-based task index. When n exceeds the part count several tasks share one chunk (splitParts reuses parts) and get the same group: dedupe by chunkOf before moving it. */
    part: (i) => taskGroup[Math.min(Math.max(i, 1), count) - 1].group,
    look,
    homeOf: (i) => taskGroup[Math.min(Math.max(i, 1), count) - 1].home.clone(),
    glow: (i, strength) => {
      const targets = i === 'all' ? pgs : [taskGroup[Math.min(Math.max(i, 1), count) - 1]].filter(Boolean);
      for (const pg of targets) for (const e of pg.entries) {
        e.aura.visible = strength > 0;
        (e.aura.material as THREE.ShaderMaterial).uniforms.strength.value = strength;
      }
    },
    lit: (i, intensity) => {
      const targets = i === 'all' ? pgs : [taskGroup[Math.min(Math.max(i, 1), count) - 1]].filter(Boolean);
      for (const pg of targets) for (const e of pg.entries) for (const m of e.lit) m.emissiveIntensity = intensity;
    },
    tick: (t) => { for (const e of entries.values()) (e.aura.material as THREE.ShaderMaterial).uniforms.t.value = t; },
    jets, nozzles: jets,
    dispose: () => { for (const m of created) m.dispose(); root.removeFromParent(); },
  };
}

export const makeRocket = (template: THREE.Object3D): RocketActor => makeHero(template, HERO_PROFILE.rocket);
