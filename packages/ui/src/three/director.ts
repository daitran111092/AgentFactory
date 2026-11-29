// Director (spec §5): what each scene shows (`poseOf`, pure) and one stage putting it on screen (`makeStage`).
// Stage frame: the world turns the stage root π (camera on +z); everything here lives under `content`,
// turned by π so the rocket faces outward, towards the camera (content +z = towards the camera).
import * as THREE from 'three';
import type { StageView } from '../components/Workflow3D.tsx';
import type { MakeStage, StageActor, WorldCtx } from './world.ts';
import { type Scene, type Layer, type Playing } from './stage-queue.ts';
import { TOWER, TOWER_SCALE } from './rig.ts';
import { HEROES, heroOf, type HeroKey } from './heroes.ts';
import type { StageState } from './stage-script.ts';
import { makeHero, type Look, type RocketActor } from './actors/rocket.ts';
import { makeTower, type TowerActor } from './actors/tower.ts';
import { makeEngineer, type EngineerActor } from './actors/engineer.ts';
import { ROCKET_H, engineerScale, panelCells } from './layout.ts';
import { makePartsPanel } from './parts-panel.ts';
import { EMISSIVE } from './look.ts';
import { panelOf, type PanelCell } from './panel-state.ts';
import { cloudPointScale, makeCloud, type Cloud } from './fx/cloud.ts';
import { BEAMS, BEAM_LIFT, WARM_BEAM, makeProjector } from './fx/projector.ts';
import { pickBand, sampleSurface, type Surface } from './fx/surface.ts';
import { makeSparks } from './fx/sparks.ts';
import { makeFlame, type Flame } from './fx/flame.ts';
import { makeArmsCrew, type CrewWork } from './crew.ts';
import { MAX_LANES, armLanes, beamLane, droneLanes, laneScale, laneXs, lanesOf, type Lane, type LaneStation } from './lanes.ts';
import { makeDroneCrew } from './actors/drone.ts';

export { armMount, ARM_SCALE, ARM_BASE_R, TIP_LIGHT } from './crew.ts';

export type EngineerMode = 'idle' | 'wait' | 'walk' | 'cheer';
export interface Pose {
  cloud: { form: number; reveal: number | null } | null;     // point cloud; reveal = fraction of the rocket height
  rocket: 'none' | 'holo' | 'parts' | 'assembled';
  look: { all?: Look; done?: number[]; part?: { i: number; look: Look; clip?: { below: Look; y01: number } } };
  partAt: { i: number; where: 'center' | 'leave'; k: number } | null;
  arms: 'hidden' | 'rest' | 'weld';                          // weld height comes from weldPath
  scan: { y01: number; color: string } | null;               // fraction of the centred part (or the whole rocket)
  beams: boolean; tower: { rise: number; hose: number; crane: number } | null;   // tower: null until finish
  shake: number; flame: number; engineer: EngineerMode;
  /** home = assembled positions; single = only `partAt` on the pad centre; assemble = parts arrive one by one by k; empty = no parts. */
  layout: 'home' | 'single' | 'assemble' | 'empty' | 'lanes';
  /** ≥2 parallel tasks: one entry per part on the pad / lit in place (spec parallel-tasks); null otherwise. */
  lanes: LanePose[] | null;
  /** Hologram scan line (fraction of the rocket height) while projecting; null = fully shown. */
  reveal: number | null;
  spin: number; holoScan: number;
  /** Aura strengths (all parts / one part). */
  glow: { all?: number; part?: { i: number; s: number } };
  /** See-through review: the scanned part / rocket is an x-ray hologram with a white band at `scan` (no ring); beams land on it. */
  xray: boolean;
  /** Drone crew: hidden (arms crew), perched, or working on `focus`. */
  crew: 'hidden' | 'perch' | 'work';
  /** In-place hero lift-off (ending 'hover') 0..1. */
  hover: number;
  /** In-place assemble aura wave progress, or null. */
  wave: number | null;
  /** Task the drones focus on, or null. */
  focus: number | null;
}

/** One parallel task on the pad (spec parallel-tasks §4.2); `leave`: 0..1 once the primary's taskDone flies it off. */
export interface LanePose { i: number; primary: boolean; station: LaneStation | 'done'; look: Look; clip?: { below: Look; y01: number }; glow: number; scan: { y01: number; color: string } | null; leave: number | null }

export const SCAN = { review: '#60A5FA', fix: '#FB923C', done: '#4ADE80' } as const;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
/** The look of the not-yet-welded part above the weld line, per layer (the new layer shows below it): before clay the
 *  part is still the square-grid hologram (hero polish 5). */
const UNDER: Record<Layer, Look> = { clay: 'holo', rough: 'clay', final: 'rough' };
const pingPong = (k: number, sweeps = 1) => 0.5 - 0.5 * Math.cos(k * Math.PI * 2 * sweeps);
/** Brainstorm cloud: forms with the time the idea has been open, tending to 0.85 (spec §5 row 1). */
const formSince = (since: string | null, now: number) => {
  const at = since ? Date.parse(since) : NaN;
  if (Number.isNaN(at)) return 0.12;
  return Math.max(0.05, 0.85 * (1 - Math.exp(-Math.max(0, now - at) / 240_000)));
};

const BASE: Pose = {
  cloud: null, rocket: 'parts', look: {}, partAt: null, arms: 'hidden', scan: null, beams: false, tower: null,
  shake: 0, flame: 0, engineer: 'idle', layout: 'empty', reveal: null, spin: 0, holoScan: 1, glow: {}, xray: false,
  crew: 'hidden', hover: 0, wave: null, focus: null, lanes: null,
};

export const SPIN = 0.35;
const NONE: ReadonlySet<number> = new Set();
const holoAll = { rocket: 'holo' as const, layout: 'home' as const, look: { all: 'holo' as Look } };
/** What a stage shows `k` (0..1) of the way through `scene` (spec §3 table). Pure. */
export function poseOf(scene: Scene, k: number, now = Date.now(), hero: HeroKey = HEROES[0].key, done: ReadonlySet<number> = NONE, lanes: Lane[] = []): Pose {
  const inPlace = heroOf(hero).build === 'inPlace';
  const p = inPlace ? inPlacePose(scene, k, now, done) : rocketPose(scene, k, now);
  if (lanes.length < 2) return p;
  const lp = lanePoses(scene, k, lanes);
  const anyReview = lp.some((l) => l.station === 'review'), anyArms = lp.some((l) => l.station === 'implement' || l.station === 'fix');
  if (inPlace) return withInPlaceLanes(p, lp, anyReview);
  return { ...p, layout: 'lanes', lanes: lp, spin: SPIN, arms: anyArms ? 'weld' : 'rest', beams: anyReview, xray: anyReview, scan: null, glow: {} };
}
/** In-place heroes with parallel tasks (spec parallel-tasks §5): parts lit where they stand; spin only when every lane is review. */
function withInPlaceLanes(p: Pose, lp: LanePose[], anyReview: boolean): Pose {
  const allReview = lp.every((l) => l.station === 'review'), anyWork = lp.some((l) => l.station === 'implement' || l.station === 'fix');
  return { ...p, layout: 'home', lanes: lp, spin: allReview ? SPIN : 0, crew: anyWork ? 'work' : 'perch', beams: anyReview, xray: anyReview, arms: 'hidden' };
}

const restLane = (l: Lane, k: number): LanePose =>
  l.station === 'review' ? { i: l.i, primary: l.primary, station: 'review', look: 'holo', glow: 0, scan: { y01: pingPong(k, 2), color: SCAN.review }, leave: null }
    : l.station === 'fix' ? { i: l.i, primary: l.primary, station: 'fix', look: 'final', glow: 1, scan: { y01: 0.6, color: SCAN.fix }, leave: null }
      : { i: l.i, primary: l.primary, station: 'implement', look: 'final', glow: 1, scan: null, leave: null };
/** Each lane's look (pure): the primary plays `scene` at k, the others rest by their station. */
export function lanePoses(scene: Scene, k: number, lanes: Lane[]): LanePose[] {
  return lanes.map((l) => {
    if (!l.primary) return restLane(l, k);
    switch (scene.k) {
      case 'weld': return { ...restLane(l, k), look: UNDER[scene.layer], clip: { below: scene.layer, y01: k }, glow: 0 };
      case 'taskDone': return { i: l.i, primary: true, station: 'done', look: 'final', glow: k < 0.6 ? 3 - 2 * (k / 0.6) : 1, scan: null, leave: k < 0.6 ? null : (k - 0.6) / 0.4 };
      default: return restLane(l, k);
    }
  });
}
/** Tasks sharing a part group show once (Review Focus 4): the primary first, then by number. */
export function dedupeByChunk(lanes: Lane[], chunkOf: (i: number) => number): Lane[] {
  const seen = new Set<number>(), out: Lane[] = [];
  for (const l of [...lanes].sort((a, b) => Number(b.primary) - Number(a.primary))) { const c = chunkOf(l.i); if (!seen.has(c)) { seen.add(c); out.push(l); } }
  return out.sort((a, b) => a.i - b.i);
}
function rocketPose(scene: Scene, k: number, now: number): Pose {
  const part = (i: number) => ({ layout: 'single' as const, partAt: { i, where: 'center' as const, k }, spin: SPIN });
  switch (scene.k) {
    case 'cloud': return { ...BASE, rocket: 'none', cloud: { form: formSince(scene.since, now), reveal: null } };
    case 'project': return { ...BASE, ...holoAll, cloud: { form: Math.min(1, 0.5 + 2 * k), reveal: k }, reveal: k, beams: true, spin: SPIN * 0.5 };
    case 'hologram': return { ...BASE, ...holoAll, spin: SPIN };
    case 'planning': return { ...BASE, ...holoAll, spin: SPIN, holoScan: 2.2 };
    case 'split': return { ...BASE, ...holoAll, spin: SPIN, glow: {} };
    case 'grid': return { ...BASE, layout: 'empty' };
    case 'weld': return { ...BASE, ...part(scene.task), look: { part: { i: scene.task, look: UNDER[scene.layer], clip: { below: scene.layer, y01: k } } }, arms: 'weld' };
    case 'polish': return { ...BASE, ...part(scene.task), look: { part: { i: scene.task, look: 'final' } }, arms: 'weld', glow: { part: { i: scene.task, s: 1 } } };
    case 'review': return { ...BASE, ...part(scene.task), look: { part: { i: scene.task, look: 'holo' } }, arms: 'rest', scan: { y01: pingPong(k, 2), color: SCAN.review }, beams: true, xray: true };
    case 'fix': return { ...BASE, ...part(scene.task), look: { part: { i: scene.task, look: 'final' } }, arms: 'weld', scan: { y01: 0.6, color: SCAN.fix }, glow: { part: { i: scene.task, s: 1 } } };
    // Green flash on the pad (first 60 %), then the part leaves it.
    case 'taskDone': return {
      ...BASE, layout: 'single', spin: SPIN, look: { part: { i: scene.task, look: 'final' } }, arms: 'rest',
      partAt: { i: scene.task, where: k < 0.6 ? 'center' : 'leave', k: k < 0.6 ? k / 0.6 : (k - 0.6) / 0.4 },
      glow: { part: { i: scene.task, s: k < 0.6 ? 3 - 2 * (k / 0.6) : 1 } },
    };
    case 'assemble': return { ...BASE, layout: 'assemble', look: { all: 'final' }, spin: SPIN, glow: { all: 1 } };
    case 'assembled': return { ...BASE, rocket: 'assembled', layout: 'home', look: { all: 'final' }, spin: SPIN, glow: { all: 1 } };
    case 'finalReview': return {
      ...BASE, rocket: 'assembled', layout: 'home', look: { all: scene.fix ? 'final' : 'holo' }, spin: SPIN, glow: scene.fix ? { all: 1 } : {},
      scan: { y01: scene.fix ? 0.55 : pingPong(k), color: SCAN.done }, beams: !scene.fix, arms: scene.fix ? 'weld' : 'hidden', xray: !scene.fix,
    };
    case 'finish': return {
      ...BASE, rocket: 'assembled', layout: 'home', look: { all: 'final' }, glow: { all: 1 }, engineer: 'walk', spin: SPIN * (1 - k),
      tower: { rise: k, hose: clamp01(3 * k - 2), crane: clamp01(3 * k - 2) },   // the body rises all scene; hose + crane connect in the last third
    };
    case 'ready': return {
      ...BASE, rocket: 'assembled', layout: 'home', look: { all: 'final' }, glow: { all: 1 }, engineer: 'cheer', spin: 0,
      tower: { rise: 1, hose: 1, crane: 1 }, shake: 0.0015, flame: 0.3,
    };
  }
}

const smooth = (x: number) => x * x * (3 - 2 * x);
/** Built in place (profile build 'inPlace', spec §5): by drones; spins only under the review laser; lifts off instead of the tower. */
function inPlacePose(scene: Scene, k: number, now: number, done: ReadonlySet<number>): Pose {
  const p = rocketPose(scene, k, now);
  const g: Pose = { ...p, arms: 'hidden', layout: 'home', partAt: null, tower: null, flame: 0, spin: 0, crew: 'perch' };
  const built = (part?: Pose['look']['part']): Pose['look'] => ({ all: 'holo', done: [...done].sort((a, b) => a - b), ...(part ? { part } : {}) });
  switch (scene.k) {
    case 'cloud': case 'project': case 'hologram': case 'planning': return { ...p, arms: 'hidden', crew: 'perch' };
    case 'split': return { ...g, look: { all: 'holo' } };
    case 'grid': return { ...g, rocket: 'parts', look: built() };
    case 'weld': return { ...g, look: built(p.look.part), focus: scene.task, crew: 'work' };
    case 'polish': return { ...g, look: built({ i: scene.task, look: 'final' }), focus: scene.task, glow: { part: { i: scene.task, s: 1 } }, crew: 'work' };
    case 'review': return { ...g, look: built({ i: scene.task, look: 'holo' }), focus: scene.task, scan: p.scan, beams: true, xray: true, spin: SPIN };
    case 'fix': return { ...g, look: built({ i: scene.task, look: 'final' }), focus: scene.task, scan: p.scan, glow: { part: { i: scene.task, s: 1 } }, crew: 'work' };
    case 'taskDone': return { ...g, look: built({ i: scene.task, look: 'final' }), focus: scene.task, glow: { part: { i: scene.task, s: k < 0.6 ? 3 - 2 * (k / 0.6) : 1 } } };
    case 'assemble': return { ...g, look: { all: 'final' }, glow: { all: 1 }, wave: k };
    case 'assembled': return { ...g, rocket: 'assembled', look: { all: 'final' }, glow: { all: 1 } };
    case 'finalReview': return { ...p, arms: 'hidden', layout: 'home', spin: scene.fix ? 0 : SPIN, crew: scene.fix ? 'work' : 'perch' };
    case 'finish': return { ...g, rocket: 'assembled', look: { all: 'final' }, glow: { all: 1 }, engineer: 'walk', hover: smooth(k), flame: 0.3 + 0.6 * k };
    case 'ready': return { ...g, rocket: 'assembled', look: { all: 'final' }, glow: { all: 1 }, engineer: 'cheer', hover: 1, shake: 0.0015, flame: 0.9 };
  }
}
export function doneTasks(scene: Scene, k: number, st: StageState): Set<number> {
  const out = new Set(st.tasks.filter((t) => t.station === 'done').map((t) => t.i));
  if (scene.k === 'taskDone' && k >= 0.5) out.add(scene.task);
  return out;
}

/** Scenes whose pose runs one way (k 0 → 1): resting on one holds its end instead of replaying it every loop. */
const ONE_WAY: ReadonlySet<Scene['k']> = new Set(['project', 'split', 'weld', 'taskDone', 'assemble', 'finish', 'ready', 'assembled', 'hologram', 'planning', 'cloud', 'grid']);
/** k periodic resting scenes freeze on under reduced motion (scan ring / welding arms mid-part). */
export const STILL_K = 0.25;
/** The k a stage draws (spec §6): a queued scene plays by its k; resting, a one-way scene holds its end, a periodic one
 *  loops — or, under reduced motion, freezes on STILL_K (static pose). */
export function drawK(p: Playing, still: boolean): number {
  if (!p.resting) return still ? 1 : p.k;
  if (ONE_WAY.has(p.scene.k)) return 1;
  return still ? STILL_K : p.k;
}

/** 👋 takes the stage only once its queue has reached the present (spec §6); the HTML bubble alone is immediate. */
export function waitingOf(view: StageView): boolean { return !!view.state.wait && view.playing.resting; }

/** Engineer clip for a stage: 👋 / ❓ only once its queue has reached the present (spec §6), else the pose's. */
export function engineerModeOf(view: StageView): EngineerMode {
  if (waitingOf(view) || (view.state.ask && view.playing.resting)) return 'wait';
  return poseOf(view.playing.scene, view.playing.k).engineer;
}

const PEDESTAL = 0.12;

/** Scenes whose spin stops where it is (Ruling R12): finish slows SPIN → 0 (pose.spin), ready holds that angle. */
const HOLD_ANGLE: ReadonlySet<Scene['k']> = new Set(['finish', 'ready']);
const BEAM_HZ = 20;

/** Part box in its group's own frame (meshes are direct children of the group). */
function localBox(group: THREE.Group): THREE.Box3 {
  const b = new THREE.Box3(), mb = new THREE.Box3();
  for (const c of group.children) {
    const m = c as THREE.Mesh; if (!m.isMesh) continue;
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    m.updateMatrix(); b.union(mb.copy(m.geometry.boundingBox!).applyMatrix4(m.matrix));
  }
  return b;
}

export const makeStage: MakeStage = (ctx: WorldCtx, first: StageView): StageActor => {
  const root = new THREE.Group(); root.name = `stage-${first.state.rootId}`;
  const content = new THREE.Group(); content.rotation.y = Math.PI; root.add(content);
  const owned: { dispose(): void }[] = [];
  const heroKey: HeroKey = ctx.hero ?? HEROES[0].key, profile = heroOf(heroKey);
  /** The hero's turn (profile yaw) for things sampled from the raw template (cloud, whole-hero surface / box); null at yaw 0. */
  const yawM = profile.yaw ? new THREE.Matrix4().makeRotationY(profile.yaw) : null;

  // The round launch platform, scaled so the rocket stands on it at model scale 1, its pad top centred on the content origin.
  // The tower body stays hidden until finish.
  const tower: TowerActor = makeTower(ctx.assets.tower.scene);
  tower.root.scale.setScalar(TOWER_SCALE); content.add(tower.root); owned.push(tower);
  content.updateMatrixWorld(true);
  const padP = content.worldToLocal(tower.padTop(new THREE.Vector3()));
  tower.root.position.x -= padP.x; tower.root.position.z -= padP.z;
  const padY = padP.y;
  tower.showTower(false);
  content.updateMatrixWorld(true);
  // The standing tower's top (content y; the body grows from the floor, so it scales with the rise) — framed once it shows.
  const towerTopFull = new THREE.Box3().setFromObject(tower.root).applyMatrix4(new THREE.Matrix4().copy(content.matrixWorld).invert()).max.y;
  let towerTop = 0;
  const platform = new THREE.Box3();
  tower.root.traverse((o) => { const m = /(\d+)$/.exec(o.name); if ((o as THREE.Mesh).isMesh && m && TOWER.padParts.includes(Number(m[1]))) platform.expandByObject(o); });
  platform.applyMatrix4(new THREE.Matrix4().copy(content.matrixWorld).invert());
  const padR = platform.isEmpty() ? 0 : Math.max(platform.max.x - platform.min.x, platform.max.z - platform.min.z) / 2;

  // Projector eyes: the platform's 4 yellow clamps.
  const eyes4 = TOWER.eyes.map(() => new THREE.Vector3());
  const eyes4Local = tower.eyes(eyes4).map((e) => content.worldToLocal(e.clone()));
  const projector = makeProjector(eyes4Local); content.add(projector.root); owned.push(projector);
  const sparks = makeSparks(); content.add(sparks.points); owned.push(sparks);

  const template = ctx.assets.model.scene;
  const rocket: RocketActor = makeHero(template, profile); content.add(rocket.root); owned.push(rocket);
  // The parts panel's own rocket (spec decision 8): thumbnails drawn after the composer, never the pad rocket's parts.
  const panel = makePartsPanel(template, profile); owned.push(panel);
  let lastCells: PanelCell[] | null = null;
  rocket.root.position.set(0, padY, 0);
  // Model-space rocket height (template at identity) — the cloud and hologram reveal share it.
  template.updateMatrixWorld(true);
  const tplMeshes: THREE.Mesh[] = []; template.traverse((o) => { if ((o as THREE.Mesh).isMesh) tplMeshes.push(o as THREE.Mesh); });
  const rocketBox = new THREE.Box3().setFromObject(template);
  if (yawM) rocketBox.applyMatrix4(yawM);

  let cloud: Cloud | null = null;
  let flame: Flame | null = null;
  const arms = profile.crew === 'arms' ? makeArmsCrew(content, ctx.assets.crew.scene, sparks) : null;   // after the rocket: content child order as before
  // Drone crew (spec §6): four drones perched on the clamps (they carry the projector eyes) + their warm work beams.
  const drones = profile.crew === 'drones' ? makeDroneCrew(ctx.assets.crew.scene, eyes4Local, undefined, profile.crewRadius) : null;
  const workBeams = drones ? makeProjector(eyes4Local, WARM_BEAM) : null;
  if (drones && workBeams) {
    content.add(drones.root, workBeams.root); owned.push(drones, workBeams);
    workBeams.root.traverse((o) => { if (o.userData.eye) o.visible = false; });   // the main projector already glows at the drone eyes
  }
  const eyeBuf = eyes4Local.map((e) => e.clone());
  let lift = 0, workAcc = 1, workScene = '', droneT = 0;   // droneT: the drones' clock, paused while the session is idle

  const applied = new Map<number, string>();                          // chunk → look key last applied
  const boxes = new Map<THREE.Group, THREE.Box3>();
  const boxOf = (g: THREE.Group) => { let b = boxes.get(g); if (!b) { b = localBox(g); boxes.set(g, b); } return b; };
  let n = 0, firstFrame = true, frozenK: number | null = null, beamAcc = 1, beamsOn = false, beamScene = '';
  const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _c = new THREE.Vector3(), _box = new THREE.Box3(), _inv = new THREE.Matrix4();
  const beamTargets = Array.from({ length: BEAMS }, () => new THREE.Vector3());   // one landing point per beam, as hologram.html
  const beamTargets2 = Array.from({ length: BEAMS }, () => new THREE.Vector3());  // drone work beams
  const _m = new THREE.Matrix4(), _mi = new THREE.Matrix4();
  const holoMats: THREE.ShaderMaterial[] = [];
  // Beam targets: surface points of the whole rocket (template = rocket.root's frame) or of one part (its group's frame).
  const surfaces = new Map<THREE.Object3D, Surface>();
  const surfaceOf = (o: THREE.Object3D): Surface => {
    let sf = surfaces.get(o);
    if (!sf) {
      const items = o === rocket.root ? tplMeshes.map((mesh) => ({ mesh, matrix: yawM ? yawM.clone().multiply(mesh.matrixWorld) : mesh.matrixWorld }))
        : o.children.filter((c): c is THREE.Mesh => (c as THREE.Mesh).isMesh).map((mesh) => { mesh.updateMatrix(); return { mesh, matrix: mesh.matrix }; });
      sf = sampleSurface(items, o === rocket.root ? 12000 : 3000); surfaces.set(o, sf);
    }
    return sf;
  };
  const laneBeamBuf = Array.from({ length: MAX_LANES }, () => Array.from({ length: BEAMS }, () => new THREE.Vector3()));
  /** Beam landing points on part `g` in a thin band at content y `y` (fallback: a circle round its work box), into `out`. */
  const bandOn = (g: THREE.Group, w: CrewWork & { radius: number }, y: number, halfBand: number, out: THREE.Vector3[]) => {
    _m.copy(_inv).multiply(g.matrixWorld); _mi.copy(_m).invert();
    const ly = _v.set(w.c.x, y, w.c.z).applyMatrix4(_mi).y;
    if (pickBand(surfaceOf(g), ly - halfBand, ly + halfBand, out)) for (const p of out) p.applyMatrix4(_m);
    else out.forEach((p, q) => { const a = (q / out.length) * Math.PI * 2; p.set(w.c.x + Math.cos(a) * w.radius, y, w.c.z + Math.sin(a) * w.radius); });
    return out;
  };
  /** A part's work box in content space (lanes: rings, beams, per-arm welds). */
  const workOf = (g: THREE.Group): CrewWork & { radius: number } => {
    const b = new THREE.Box3().copy(boxOf(g)).applyMatrix4(g.matrixWorld).applyMatrix4(_inv);
    const half = Math.max(b.max.x - b.min.x, b.max.z - b.min.z) / 2;
    return { lb: b, c: b.getCenter(new THREE.Vector3()), half, radius: half + 0.04 };
  };

  const setLook = (i: number, look: Look, clip?: { below: Look; y01: number }, every = false) => {
    const key = `${look}/${clip?.below ?? ''}`; const c = rocket.chunkOf(i);
    if (!every && applied.get(c) === key) return;
    applied.set(c, key); rocket.look(i, look, clip);
  };
  const chunks = (): number[] => {                                    // one representative task per distinct part group
    const seen = new Set<number>(), out: number[] = [];
    for (let i = 1; i <= Math.max(1, n || rocket.slots()); i++) { const c = rocket.chunkOf(i); if (!seen.has(c)) { seen.add(c); out.push(i); } }   // no plan yet: every group (a hero may have more than the rocket's 14)
    return out;
  };
  const centreOf = (g: THREE.Group, out: THREE.Vector3) => { const b = boxOf(g); return out.set(0, (b.max.y - b.min.y) / 2 + PEDESTAL, 0); };

  const update = (view: StageView, dt: number) => {
    const st = view.state, still = ctx.still, t = ctx.time;
    // 👋: freeze at the current k once the queue rests on the waiting state.
    const waiting = waitingOf(view);
    if (waiting) frozenK ??= drawK(view.playing, still); else frozenK = null;
    const k = frozenK ?? drawK(view.playing, still);
    const scene = view.playing.scene;
    const done = profile.build === 'inPlace' ? doneTasks(scene, k, view.shown) : undefined;
    const lanes = dedupeByChunk(lanesOf(scene, view.shown), (i) => rocket.chunkOf(i));
    const pose = poseOf(scene, k, Date.now(), heroKey, done, lanes);
    const snap = firstFrame || still;
    const ease = snap ? 1 : 1 - Math.exp(-dt * 5);

    if (st.n > 0 && st.n !== n) { n = st.n; rocket.setParts(n); applied.clear(); boxes.clear(); }

    // Rocket root: always on the pad centre, model scale 1.
    // 'none' hides the rocket's parts, not its root: the cloud and flame live under the root (same model frame).
    for (const ch of rocket.root.children) if (ch !== cloud?.points && ch !== flame?.root) ch.visible = pose.rocket !== 'none';
    // Tower body: hidden until finish, then rises out of the floor around the pad (the platform never moves).
    tower.showTower(!!pose.tower);
    if (pose.tower) tower.set(1, pose.tower.hose, pose.tower.crane, pose.tower.rise);
    towerTop = pose.tower ? towerTopFull * pose.tower.rise : 0;
    // Hover ending (finish / ready): lifted pose.hover · profile.hoverH off the pad, with a slow bob unless still.
    lift = pose.hover * (profile.hoverH ?? 0);
    rocket.root.position.set(0, padY + lift + (pose.hover && !still ? Math.sin(t * 2.2) * 0.006 * pose.hover : 0), 0);
    if (pose.shake && !still) rocket.root.position.add(_v.set((Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2).multiplyScalar(pose.shake));
    // Finish slows steadily to a stop and ready keeps whatever angle it stopped at (spec decision 10, Ruling R12); other
    // spin-less scenes ease the rocket back to its home angle. An in-place hero always eases home once its spin stops (spec §5).
    // Lanes: the parts spin on their own axes, the root eases home.
    if (pose.spin && !still && pose.layout !== 'lanes') rocket.root.rotation.y += pose.spin * dt;
    else if (profile.ending === 'hover' || !HOLD_ANGLE.has(scene.k)) { const r = rocket.root.rotation.y, home = Math.round(r / (Math.PI * 2)) * Math.PI * 2; rocket.root.rotation.y = snap ? home : r + (home - r) * ease; }

    // Parts: looks then positions (dedupe by chunk). single = only the task part on the pad; assemble = part `order` drops onto
    // its home over k ∈ [order/len, (order+1)/len] (parts not yet due are hidden — the panel holds them, spec decision 9).
    let centred: THREE.Group | null = null;
    const list = chunks();
    const atChunk = pose.partAt ? rocket.chunkOf(pose.partAt.i) : -1;
    const doneChunks = new Set([...(pose.look.done ?? [])].map((i) => rocket.chunkOf(i)));   // in-place: finished parts stand final
    // Parallel lanes: `lanesNow` = every lane (looks, lights, work boxes, rings, beams); `lp` = the rocket lanes layout only (slots).
    const lanesNow = pose.lanes;
    const lp = pose.layout === 'lanes' ? lanesNow : null;
    const laneOf = new Map<number, LanePose>();                       // chunk → lane
    lanesNow?.forEach((l) => laneOf.set(rocket.chunkOf(l.i), l));
    const leaving = lp?.find((l) => l.leave !== null) ?? null;
    const xsFull = lp ? laneXs(lp.length, padR) : [], xsRest = lp ? laneXs(lp.length - 1, padR) : [];
    const slotX = (j: number) => {                                    // the others slide together once the primary leaves
      if (!leaving || lp![j] === leaving) return xsFull[j];
      return xsRest[lp!.filter((l) => l !== leaving).indexOf(lp![j])];
    };
    list.forEach((i, order) => {
      const c = rocket.chunkOf(i), g = rocket.part(i);
      const lane = laneOf.get(c) ?? null, lj = lp && lane ? lp.indexOf(lane) : undefined;
      const partLook = pose.look.part && rocket.chunkOf(pose.look.part.i) === c ? pose.look.part : null;
      if (lane) setLook(i, lane.look, lane.clip, !!lane.clip);         // a lane is never `done`: before doneChunks
      else if (lp) setLook(i, 'holo');                                // rocket lanes layout: not on the pad, hidden anyway
      else if (partLook) setLook(i, partLook.look, partLook.clip, !!partLook.clip);
      else if (doneChunks.has(c)) setLook(i, 'final');
      else setLook(i, pose.look.all ?? 'final');
      const drop = pose.layout === 'assemble' ? clamp01(k * list.length - order) : 1;   // 0 = not yet due, 1 = home
      let show = pose.rocket !== 'none';
      if (pose.layout === 'empty') show = false;
      else if (pose.layout === 'single') show = c === atChunk;
      else if (pose.layout === 'assemble') show = drop > 0;
      else if (pose.layout === 'lanes') show = !!lane;
      g.visible = show;
      if (!show) return;
      if (pose.layout === 'lanes' && lane) {
        // Swept diameter (the part spins on its own axis); once the primary leaves, the rest size for one slot fewer.
        const b = boxOf(g), width = 2 * Math.hypot((b.max.x - b.min.x) / 2, (b.max.z - b.min.z) / 2);
        const sc = laneScale(width, leaving && lane !== leaving ? lp!.length - 1 : lp!.length, padR);
        centreOf(g, _v); _v.y = (_v.y - PEDESTAL) * sc + PEDESTAL; _v.x = slotX(lj!);
        let s = sc;
        if (lane.leave !== null) { _v.y += lane.leave * 0.6; s *= 1 - 0.7 * lane.leave; }
        g.scale.setScalar(snap ? s : g.scale.x + (s - g.scale.x) * ease);
        if (!still) g.rotation.y += SPIN * dt;
        g.position.lerp(_v, ease);
        return;
      }
      // every non-lanes layout: the part eases back to its home angle (Review Focus 3)
      { const a = g.rotation.y, home = Math.round(a / (Math.PI * 2)) * Math.PI * 2; g.rotation.y = snap ? home : a + (home - a) * ease; }
      if (pose.layout === 'single') {
        centreOf(g, _v);                                              // centre of the part above the pad top (rocket.root is at the pad)
        if (pose.partAt!.where === 'leave') { _v.y += pose.partAt!.k * 0.6; g.scale.setScalar(1 - 0.7 * pose.partAt!.k); } else g.scale.setScalar(1);
        centred = g;
      } else if (pose.layout === 'assemble') {
        const e = drop * drop * (3 - 2 * drop);                       // smoothstep: drops in from 0.5 above home, 0.3 → 1 scale
        g.position.copy(rocket.homeOf(i)); g.position.y += 0.5 * (1 - e); g.scale.setScalar(0.3 + 0.7 * e);
        return;                                                       // k-driven: no lag behind the drop
      } else { _v.copy(rocket.homeOf(i)); g.scale.setScalar(1); }
      g.position.lerp(_v, ease);
    });
    rocket.lit('all', EMISSIVE.rocket);                                // hazy lit; the item on the pad clearly brightest
    if (pose.partAt) rocket.lit(pose.partAt.i, EMISSIVE.item);
    if (pose.focus) rocket.lit(pose.focus, EMISSIVE.item);
    rocket.glow('all', pose.glow.all ?? 0);
    if (pose.glow.part) rocket.glow(pose.glow.part.i, pose.glow.part.s);
    if (lanesNow) for (const l of lanesNow) { rocket.lit(l.i, EMISSIVE.item); rocket.glow(l.i, l.glow); }
    if (pose.wave !== null) {                                         // in-place assemble: an aura wave climbs the body
      const h = rocketBox.max.y - rocketBox.min.y || 1;
      for (const i of list) { const y01 = (rocket.homeOf(i).y - rocketBox.min.y) / h; rocket.glow(i, 1 + 2 * Math.max(0, 1 - Math.abs(y01 - pose.wave) / 0.15)); }
    }
    rocket.tick(still ? 0 : t);
    rocket.update();
    holoMats.length = 0;
    rocket.root.traverse((o) => {                                     // hologram clock + scanline weight
      const m = (o as THREE.Mesh).material as THREE.ShaderMaterial | undefined;
      if (m && (m as THREE.ShaderMaterial).isShaderMaterial && m.uniforms?.uScan) {
        holoMats.push(m);
        m.uniforms.t.value = still ? 0 : t; m.uniforms.uScan.value = pose.holoScan; m.uniforms.uGlitch.value = still ? 0 : 1;
      }
    });
    rocket.reveal(pose.reveal);

    // What the scan / arms / beams work on: the centred part (rocket) or the focused part (in-place), else the whole rocket.
    const work = (centred ?? (pose.focus ? rocket.part(pose.focus) : null)) as THREE.Group | null;
    content.updateMatrixWorld(true);
    _inv.copy(content.matrixWorld).invert();
    const lb = work ? _box.copy(boxOf(work)).applyMatrix4(work.matrixWorld) : _box.copy(rocketBox).applyMatrix4(rocket.root.matrixWorld);
    lb.applyMatrix4(_inv);                                             // content-local (y exact; x/z AABB)
    const half = Math.max(lb.max.x - lb.min.x, lb.max.z - lb.min.z) / 2, radius = half + 0.04;
    lb.getCenter(_c);
    const laneWork = lanesNow ? lanesNow.map((l) => workOf(rocket.part(l.i))) : null;

    // Cloud: lazily sampled from the template while it's needed.
    if (pose.cloud) {
      if (!cloud) { cloud = makeCloud(tplMeshes, Math.max(1500, Math.floor(ctx.quality.cloudPoints / Math.max(1, ctx.stages)))); if (profile.yaw) cloud.points.rotation.y = profile.yaw; rocket.root.add(cloud.points); }
      const reveal = pose.cloud.reveal === null ? null : rocketBox.min.y + pose.cloud.reveal * (rocketBox.max.y - rocketBox.min.y);
      cloud.set(pose.cloud.form, reveal, still ? 0 : t, cloudPointScale(ctx.pixelRatio ?? 1, ctx.camera.position.distanceTo(rocket.root.getWorldPosition(_v))));
    } else if (cloud) { cloud.points.removeFromParent(); cloud.dispose(); cloud = null; }

    // Scan ring.
    const scanY = pose.scan ? lb.min.y + pose.scan.y01 * (lb.max.y - lb.min.y) : null;
    // Lanes: an amber ring at each fix lane's own part; review lanes use the x-ray band (no ring).
    if (laneWork) {
      projector.rings(lanesNow!.flatMap((l, j) => (l.scan && l.station === 'fix'
        ? [{ x: laneWork[j].c.x, z: laneWork[j].c.z, y: laneWork[j].lb.min.y + l.scan.y01 * (laneWork[j].lb.max.y - laneWork[j].lb.min.y), radius: laneWork[j].radius, color: l.scan.color }] : [])));
    } else projector.ring(pose.xray ? null : scanY, radius, pose.scan?.color ?? SCAN.review);
    // X-ray review: brighter rim + grid, the white band at the scan line (hologram world y). Lanes: the first review lane's
    // scan line (known limit: review lanes share one band height — the holo materials have one scanY).
    const firstReview = lanesNow ? lanesNow.findIndex((l) => l.station === 'review') : -1;
    const fw = firstReview >= 0 ? laneWork![firstReview] : null;
    const bandAt = fw ? fw.lb.min.y + lanesNow![firstReview].scan!.y01 * (fw.lb.max.y - fw.lb.min.y) : scanY;
    const bandY = pose.xray && bandAt !== null ? content.localToWorld(fw ? _w.set(fw.c.x, bandAt, fw.c.z) : _w.set(_c.x, bandAt, _c.z)).y : -1000;
    for (const m of holoMats) { m.uniforms.scanY.value = bandY; m.uniforms.uFresnel.value = pose.xray ? 1.6 : 1; m.uniforms.uGrid.value = pose.xray ? 1.8 : 1; }

    // Drones: fly to the work (the focused part, else the whole hero — final review fix) while it is built, else
    // perch; the hologram / review beams leave their eyes. Session idle or 👋: they hold where they are (their clock pauses).
    const idle = view.playing.resting && !st.running, sceneKey = `${scene.k}/${'task' in scene ? scene.task : ''}`;
    const hold = idle || waiting;
    // Lanes (in-place): each drone works on its lane's part (droneLanes), or perches while that lane is in review.
    const works = (l: LanePose) => l.station === 'implement' || l.station === 'fix';
    const droneJ = drones && lanesNow ? droneLanes(lanes) : null;     // lane index per drone (lanes ↔ lanesNow 1:1)
    /** A beam left unused by drone `i % droneJ.length`: zero length, at its own eye. */
    const atEye = (p: THREE.Vector3, i: number) => p.copy(eyeBuf[i % droneJ!.length]).setY(eyeBuf[i % droneJ!.length].y + BEAM_LIFT);
    if (drones) {
      if (lanesNow) drones.assign(droneJ!.map((j) => (works(lanesNow[j]) ? laneWork![j].lb : null)));
      else if (pose.crew === 'work') drones.work(lb); else drones.perch();
      if (!hold) droneT += dt;
      drones.update(droneT, hold ? 0 : dt, still);
      projector.setEyes(drones.eyes(eyeBuf));
    }

    // Beams (~20 Hz shimmer): to the hologram reveal line, or to the scan ring. Reduced motion: drawn once per scene.
    beamAcc += dt;
    const beamKey = `${scene.k}/${'task' in scene ? scene.task : ''}`;
    const reviewJ = lanesNow ? lanesNow.map((l, j) => (l.station === 'review' ? j : -1)).filter((j) => j >= 0) : [];
    if (reviewJ.length) {                                             // lanes: the eyes split over the review lanes
      if (!beamsOn || (still ? beamKey !== beamScene : beamAcc >= 1 / BEAM_HZ)) {
        beamAcc = 0; beamsOn = true; beamScene = beamKey;
        const per = reviewJ.map((j, r) => {
          const l = lanesNow![j], w = laneWork![j];
          return bandOn(rocket.part(l.i), w, w.lb.min.y + l.scan!.y01 * (w.lb.max.y - w.lb.min.y), 0.015, laneBeamBuf[r]);
        });
        // Drone crew: each review beam leaves a drone of that lane (others: zero length); tower clamps: split by beamLane.
        if (droneJ) beamTargets.forEach((p, i) => { const r = reviewJ.indexOf(droneJ[i % droneJ.length]); if (r >= 0) p.copy(per[r][i]); else atEye(p, i); });
        else beamTargets.forEach((p, i) => p.copy(per[beamLane(i, per.length)][i]));
        projector.beams(beamTargets);
      }
    } else if (pose.beams && (!beamsOn || (still ? beamKey !== beamScene : beamAcc >= 1 / BEAM_HZ))) {
      beamAcc = 0; beamsOn = true; beamScene = beamKey;
      const y = scanY ?? (lb.min.y + (pose.reveal ?? 1) * (lb.max.y - lb.min.y));
      // Land on the model's surface in a thin band at the line (hologram.html): just under the reveal edge, round the scan ring.
      const owner: THREE.Object3D = work ?? rocket.root;
      _m.copy(_inv).multiply(owner.matrixWorld); _mi.copy(_m).invert();  // owner → content, content → owner
      const ly = _v.set(_c.x, y, _c.z).applyMatrix4(_mi).y;
      if (pickBand(surfaceOf(owner), scanY !== null ? ly - 0.015 : ly - 0.02, scanY !== null ? ly + 0.015 : ly + 0.004, beamTargets)) {
        for (const p of beamTargets) p.applyMatrix4(_m);
      } else beamTargets.forEach((p, j) => { const a = (j / beamTargets.length) * Math.PI * 2; p.set(_c.x + Math.cos(a) * radius, y, _c.z + Math.sin(a) * radius); });
      projector.beams(beamTargets);
    } else if (!pose.beams && beamsOn) { projector.beams(null); beamsOn = false; }
    projector.glow(pose.beams ? (still ? 0 : t) : null);

    // Drone work beams (~20 Hz, warm): from the drone eyes to a band of the worked part at the weld line (else a sweep on
    // the drones' clock). Reduced motion, idle or 👋: drawn once per scene / weld layer, then held like the drones.
    workAcc += dt;
    if (workBeams) {
      workBeams.setEyes(eyeBuf);                                       // beam origins follow the drones every frame
      if (pose.crew === 'work') {
        const workKey = `${sceneKey}/${scene.k === 'weld' ? scene.layer : ''}`;
        if (still || hold ? workKey !== workScene : workAcc >= 1 / BEAM_HZ) {
          workAcc = 0; workScene = workKey;
          const sweep = 0.5 + 0.4 * Math.sin((still ? 0 : droneT) * 1.3);
          if (lanesNow) {                                              // beam i leaves eye i % 4 → its drone's working lane
            const working = lanesNow.map((l, j) => (works(l) ? j : -1)).filter((j) => j >= 0);
            const per = new Map(working.map((j, r) => {
              const l = lanesNow[j], w = laneWork![j], y01 = l.clip?.y01 ?? sweep;
              return [j, bandOn(rocket.part(l.i), w, w.lb.min.y + y01 * (w.lb.max.y - w.lb.min.y), 0.02, laneBeamBuf[r])] as const;
            }));
            if (!working.length) workBeams.beams(null);
            else {                                                     // drones on a non-working lane: zero-length beams at their eye
              beamTargets2.forEach((p, i) => { const w = per.get(droneJ![i % droneJ!.length]); if (w) p.copy(w[i]); else atEye(p, i); });
              workBeams.beams(beamTargets2);
            }
          } else {
            const wt: THREE.Object3D = work ?? rocket.root, b = work ? boxOf(work) : rocketBox;
            const y01 = pose.look.part?.clip?.y01 ?? sweep;
            const ly = b.min.y + y01 * (b.max.y - b.min.y);
            _m.copy(_inv).multiply(wt.matrixWorld);                    // part / hero → content
            if (pickBand(surfaceOf(wt), ly - 0.02, ly + 0.02, beamTargets2)) { for (const p of beamTargets2) p.applyMatrix4(_m); workBeams.beams(beamTargets2); } else workBeams.beams(null);
          }
        }
      } else { workBeams.beams(null); workScene = ''; }
    }

    // Arms (crew.ts). Session idle on a resting scene: arms hold their last pose (spec §5 "đứng yên tư thế cuối").
    const armJ = lp ? armLanes(lp, lp.map((_, j) => slotX(j))) : null;
    arms?.update({ pose, lb, c: _c, half, t, still, idle, waiting, sceneKey: lp ? `${sceneKey}/${lp.map((l) => `${l.i}${l.station}`).join(',')}` : sceneKey,
      ...(armJ ? { per: armJ.map((j) => (j === null ? null : laneWork![j])) } : {}) });
    if (!still) sparks.step(dt);

    // Flame (ready): lazily, under the rocket so it follows the pad scale.
    if (pose.flame > 0 && !flame) { flame = makeFlame(rocket.jets()); rocket.root.add(flame.root); }
    if (flame) { flame.root.visible = pose.flame > 0; flame.set(pose.flame, still ? 0 : t, lift); }   // lift: the pad under the feet

    lastCells = panelOf(scene, k, view.shown);                        // what has played, like the HTML frames (final review I1)
    panel.sync(st.n, lastCells, t, still);
    firstFrame = false;
  };

  return {
    root, update,
    padTop: () => padY,
    padRadius: () => padR,
    towerTop: () => towerTop,
    lift: () => lift,
    height: () => profile.height,
    crew: () => drones,
    padRocket: () => rocket,
    panel: () => lastCells,
    drawPanel(renderer, w, h) { if (lastCells) panel.draw(renderer, panelCells(lastCells.length, w, h), h); },
    dispose() {
      cloud?.points.removeFromParent(); cloud?.dispose(); cloud = null;
      flame?.root.removeFromParent(); flame?.dispose(); flame = null;
      arms?.dispose();
      for (const o of owned) o.dispose();
      root.removeFromParent();
    },
  };
};

/** The engineer beside the hero pad (spec decision 7): a tenth of the rocket (ROCKET_H tall at scale 1). */
export function makeEngineerActor(ctx: WorldCtx): EngineerActor {
  const box = new THREE.Box3().setFromObject(ctx.assets.engineer.scene);
  return makeEngineer(ctx.assets.engineer, engineerScale(box.max.y - box.min.y, ROCKET_H));
}
