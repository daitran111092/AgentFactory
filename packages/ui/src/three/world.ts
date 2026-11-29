import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { StageView, World3D } from '../components/Workflow3D.tsx';
import { loadAssets, releaseAssets, type Assets } from './assets.ts';
import { ENGINEER_HERO, PANEL, ROCKET_H, frameBetween, heroArea, heroSpan, heroView, zoomStep } from './layout.ts';
import { CHAT_FRAC } from '../components/wf-layout.ts';
import { BLOOM, LIGHTS, makeBackdrop } from './look.ts';
import { makeFloor } from './fx/floor.ts';
import { Rain } from './fx/rain.ts';
import { Quality } from './quality.ts';
import { HEROES, type HeroKey } from './heroes.ts';
import type { RocketActor } from './actors/rocket.ts';
import type { DroneCrew } from './actors/drone.ts';
import type { PanelCell } from './panel-state.ts';
import type { StageState } from './stage-script.ts';
import { engineerModeOf, makeEngineerActor, makeStage as directorStage } from './director.ts';

/** `stages`: how many stages are drawn (always 1 — the hero; the cloud's point budget is shared between them). */
/** `pixelRatio`: the renderer's (point sizes follow it, as hologram.html). */
export interface WorldCtx { scene: THREE.Scene; camera: THREE.PerspectiveCamera; assets: Assets; quality: Quality; still: boolean; time: number; stages: number; pixelRatio?: number; hero?: HeroKey }
/** Implemented by the director (makeStage): one per stage, driven every frame. */
export interface StageActor {
  root: THREE.Group; update(view: StageView, dt: number): void; dispose(): void;
  /** Content-local y of the pad top (the stage root's origin is the pad centre on the floor). */
  padTop?(): number;
  /** Horizontal half-extent of the round platform, content units. */
  padRadius?(): number;
  /** Content y of the tower's top while it stands (finish / ready), else 0: the hero view frames it (heroSpan). */
  towerTop?(): number;
  /** Content units the hero is raised above the pad (ending 'hover'): framed on top of the pad (heroSpan). */
  lift?(): number;
  /** The hero's height at model scale 1 (its profile height, spec §3): heroSpan frames up to it. */
  height?(): number;
  /** The hero's drone crew (crew 'drones'), null for an arms crew (read by tests only). */
  crew?(): DroneCrew | null;
  /** The rocket standing on the pad (read by tests only). */
  padRocket?(): RocketActor;
  /** The parts panel cells drawn this frame (null: no panel in this scene). */
  panel?(): PanelCell[] | null;
  /** Parts panel thumbnails, drawn over the composed frame into their cells (CSS px canvas size). */
  drawPanel?(renderer: THREE.WebGLRenderer, w: number, h: number): void;
}
export type MakeStage = (ctx: WorldCtx, view: StageView) => StageActor;
export interface WorldExtras { makeStage?: MakeStage; makeEngineer?: (ctx: WorldCtx) => { root: THREE.Object3D; update(dt: number, faceYaw: number, mode: 'idle' | 'wait' | 'walk' | 'cheer', still?: boolean): void; dispose?(): void } }

/** Chat-mode sessions (spec §5): no rocket stages — one shared cloud, the engineer following the session's 👋. */
export const cloudView = (e: { running: boolean; wait: boolean }): StageView => {
  const state: StageState = { rootId: 'cloud', title: '', phase: 'brainstorm', since: null, n: 0, tasks: [], bounded: false, finalFix: false, wait: e.wait ? '👋' : null, ask: false, running: e.running };
  return { state, shown: state, playing: { scene: { k: 'cloud', since: null }, t: 0, k: 0, resting: true }, focused: true };
};

/** The one stage drawn (spec decision 6): the focused view, else the newest. */
export function pickHeroView(views: StageView[]): StageView | null {
  return views.find((v) => v.focused) ?? views.at(-1) ?? null;
}

/** The engineer's yaw toward the pad centre from ENGINEER_HERO. */
const ENGINEER_YAW = Math.atan2(-ENGINEER_HERO.x, -ENGINEER_HERO.z);

/** Rate (1/s) the rest view eases to a new framing. */
const REST_EASE = 3;
/** Frame budget: 30 fps while something moves. */
export const FRAME_MS = 1000 / 30;
/** Time between frames: 30 fps while something moves, 5 fps when the scene is idle. */
export const frameInterval = (moving: boolean): number => (moving ? FRAME_MS : 200);

/** The render loop: no frames while the tab is hidden, a held frame while unfocused, `frameInterval` apart.
 *  `setMoving(true)` / `kick` draw on the very next rAF; a throwing `draw` stops the loop and calls `onError`. */
export function makeFrameLoop(draw: (now: number) => void, onError: (reason: string) => void) {
  let raf = 0, last = performance.now(), moving = true;
  const frame = (now: number) => {
    raf = 0;
    if (document.hidden) return;
    if (now - last < frameInterval(moving) - 2) { raf = requestAnimationFrame(frame); return; }
    last = now;
    try { draw(now); } catch (e) { raf = -1; onError(e instanceof Error ? e.message : String(e)); return; }
    if (document.hasFocus()) raf = requestAnimationFrame(frame);    // unfocused: this frame stays up until focus comes back
  };
  /** Start (or resume) the loop; the next rAF draws. */
  const kick = () => { if (!raf && !document.hidden) { last = -Infinity; raf = requestAnimationFrame(frame); } };
  return {
    kick,
    /** Only the idle → moving edge wakes the loop (and only a focused one: an unfocused window keeps its held frame). */
    setMoving(m: boolean) { const wasIdle = !moving; moving = m; if (m && wasIdle) { last = -Infinity; if (document.hasFocus()) kick(); } },
    get moving() { return moving; },
    stop() { cancelAnimationFrame(raf); raf = -1; },
  };
}

export async function createWorld(host: HTMLElement, opts: { still: boolean; engineer: { running: boolean; wait: boolean }; cloudOnly: boolean; hero?: HeroKey; onError?(reason: string): void }, extras: WorldExtras = {}): Promise<World3D> {
  const canvas = document.createElement('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });       // throws without WebGL → shell falls back
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.localClippingEnabled = true;
  let assets: Assets;
  try { assets = await loadAssets(opts.hero ?? HEROES[0].key); } catch (e) { renderer.dispose(); renderer.forceContextLoss(); throw e; }
  // Textures seen at a slant (tower deck, rocket skin) blur without anisotropic filtering.
  const aniso = renderer.capabilities.getMaxAnisotropy();
  for (const g of [assets.model, assets.engineer, assets.tower, assets.crew]) g.scene.traverse((o) => {
    for (const mat of (o as THREE.Mesh).material ? ([] as THREE.Material[]).concat((o as THREE.Mesh).material) : []) {
      for (const v of Object.values(mat)) if ((v as THREE.Texture | null)?.isTexture && (v as THREE.Texture).anisotropy !== aniso) { (v as THREE.Texture).anisotropy = aniso; (v as THREE.Texture).needsUpdate = true; }
    }
  });
  host.appendChild(canvas);
  const rainCanvas = document.createElement('canvas'); rainCanvas.className = 'w3d-rain'; host.appendChild(rainCanvas);
  const rain = new Rain(rainCanvas, CHAT_FRAC, PANEL.width + 2 * PANEL.margin);   // never over the parts panel column
  const scene = new THREE.Scene(); const backdrop = makeBackdrop(CHAT_FRAC); scene.background = backdrop;
  const camera = new THREE.PerspectiveCamera(38, 1, 0.01, 80);
  scene.add(new THREE.HemisphereLight(LIGHTS.sky, LIGHTS.ground, LIGHTS.hemi));
  const key = new THREE.DirectionalLight('#ffffff', LIGHTS.key); key.position.set(2, 4, 3); scene.add(key);
  const rim = new THREE.DirectionalLight(LIGHTS.rim, LIGHTS.rimI); rim.position.set(-3, 2, -3); scene.add(rim);
  const floor = makeFloor(); scene.add(floor.mesh);
  // The canvas's own antialias does not reach the composer's offscreen targets: give them MSAA, or every edge goes soft/jaggy.
  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }));
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), BLOOM.strength, BLOOM.radius, BLOOM.threshold);
  composer.addPass(bloom); composer.addPass(new OutputPass());
  // Frames are 33 ms apart by design (FRAME_MS): only degrade once they fall below ~24 fps.
  const quality = new Quality(FRAME_MS * 1.25);
  const ctx: WorldCtx = { scene, camera, assets, quality, still: opts.still, time: 0, stages: 1, pixelRatio: renderer.getPixelRatio(), hero: opts.hero ?? HEROES[0].key };
  const makeStage = extras.makeStage ?? directorStage;
  let engineer: ReturnType<NonNullable<WorldExtras['makeEngineer']>>;
  try { engineer = (extras.makeEngineer ?? makeEngineerActor)(ctx); } catch (e) { renderer.dispose(); renderer.forceContextLoss(); canvas.remove(); throw e; }
  scene.add(engineer.root);
  let eng = { ...opts.engineer };

  const actors = new Map<string, StageActor>();
  let views: StageView[] = [];
  let last = performance.now();
  // Keep the GPU cool: ≤ 30 fps while something moves, ≤ 5 fps when nothing does, none while the window is hidden.
  let external = true, easing = true;                               // external: the shell says something moves; easing: the camera has not settled
  const loop = makeFrameLoop((now) => draw(now), (r) => opts.onError?.(r));
  const sync = () => loop.setMoving(external || easing);
  // User zoom (wheel / trackpad pinch), eased; double-click goes back to the rest distance.
  let zoom = 1, zoomTo = 1;
  // The rest view eases to a new framing (the tower rising, a catch-up, another idea) instead of jumping; snaps on the
  // first frame, a resize or a new hero.
  const restPos = new THREE.Vector3(), restLook = new THREE.Vector3();
  let restSnap = true, heroId: string | null = null;
  const onWheel = (e: WheelEvent) => { e.preventDefault(); zoomTo = zoomStep(zoomTo, e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY * (e.ctrlKey ? 4 : 1)); easing = true; sync(); kick(); };
  const onDbl = () => { zoomTo = 1; easing = true; sync(); kick(); };
  canvas.addEventListener('wheel', onWheel, { passive: false }); canvas.addEventListener('dblclick', onDbl);
  const resize = () => { restSnap = true; easing = true; const w = host.clientWidth || 1, h = host.clientHeight || 1; renderer.setSize(w, h, false); composer.setSize(w, h); const a = heroArea(w); frameBetween(camera, w, h, a.left, a.right); rain.resize(w, h, Math.min(window.devicePixelRatio || 1, 2)); };
  const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize); ro?.observe(host); resize();

  const draw = (now: number) => {
    const moving = loop.moving;
    const dt = Math.min(moving ? 0.05 : 0.25, (now - last) / 1000); last = now; ctx.time += dt;
    if (moving) quality.frame(dt * 1000);                           // a 5 fps idle frame is no sign of a slow GPU
    bloom.enabled = quality.bloom && !opts.still;
    zoom = opts.still ? zoomTo : zoom + (zoomTo - zoom) * Math.min(1, dt * 10);
    const w = host.clientWidth || 1, h = host.clientHeight || 1;
    const view = views[0], actor = view ? actors.get(view.state.rootId) : undefined;
    const padTop = actor?.padTop?.() ?? 0, padR = actor?.padRadius?.() ?? 0;
    // Framed: floor → the rocket's top (it stands on the pad top), or the standing tower's, plus headroom; the pad rim and
    // the engineer kept in width.
    const span = heroSpan(padTop + (actor?.lift?.() ?? 0), actor?.towerTop?.() ?? 0, actor?.height?.() ?? ROCKET_H);
    const rest = heroView(w, h, camera.fov, span, { left: -padR, right: padR }, span.fill);
    const e = restSnap || opts.still ? 1 : 1 - Math.exp(-dt * REST_EASE); restSnap = false;
    restPos.lerp(rest.pos, e); restLook.lerp(rest.look, e);
    easing = Math.abs(zoomTo - zoom) > 1e-3 || restPos.distanceToSquared(rest.pos) + restLook.distanceToSquared(rest.look) > 1e-6;  sync();
    camera.position.copy(restPos).sub(restLook).multiplyScalar(zoom).add(restLook);
    camera.lookAt(restLook);
    floor.setRadius(4); floor.update(dt, opts.still); rain.step(dt, { still: opts.still, enabled: quality.bloom });
    if (view && actor) { actor.root.position.set(0, 0, 0); actor.root.rotation.y = Math.PI; actor.update(view, dt); }
    // The engineer stands front-left of the pad, on its rim if the pad reaches there, facing it (spec decision 7).
    const onPad = Math.hypot(ENGINEER_HERO.x, ENGINEER_HERO.z) < padR;
    engineer.root.position.set(ENGINEER_HERO.x, onPad ? padTop : 0, ENGINEER_HERO.z);
    // Ruling R2: the engineer plays the hero stage's pose (👋 / ❓ ⇒ wait once its queue is there).
    engineer.update(dt, ENGINEER_YAW, view ? engineerModeOf(view) : eng.wait ? 'wait' : 'idle', opts.still);
    composer.render();
    // Thumbnails after bloom, straight to the screen; then the full viewport back for the next frame.
    if (actor?.drawPanel) { actor.drawPanel(renderer, w, h); renderer.setViewport(0, 0, w, h); }
  };
  const kick = () => { last = performance.now(); loop.kick(); };
  document.addEventListener('visibilitychange', kick); window.addEventListener('focus', kick);
  kick();

  return {
    setStages(next: StageView[]) {
      if (opts.cloudOnly) next = [cloudView(eng)];
      const hero = pickHeroView(next); next = hero ? [hero] : [];
      if ((hero?.state.rootId ?? null) !== heroId) { heroId = hero?.state.rootId ?? null; restSnap = true; easing = true; sync(); }
      ctx.stages = 1;
      const ids = new Set(next.map((v) => v.state.rootId));
      for (const [id, a] of actors) if (!ids.has(id)) { scene.remove(a.root); a.dispose(); actors.delete(id); }
      for (const v of next) if (!actors.has(v.state.rootId)) { const a = makeStage(ctx, v); actors.set(v.state.rootId, a); scene.add(a.root); }
      views = next;
    },
    setEngineer(e) { eng = { running: e.running, wait: e.wait }; },
    setMoving(m) { external = m; sync(); },
    dispose() {
      loop.stop(); ro?.disconnect(); document.removeEventListener('visibilitychange', kick); window.removeEventListener('focus', kick);
      canvas.removeEventListener('wheel', onWheel); canvas.removeEventListener('dblclick', onDbl);
      for (const a of actors.values()) a.dispose(); actors.clear(); engineer.dispose?.();
      releaseAssets(assets);                                            // before the renderer: drops its listeners on the shared models
      floor.dispose(); backdrop.dispose(); rainCanvas.remove();
      composer.dispose(); renderer.dispose(); renderer.forceContextLoss(); canvas.remove();
    },
  };
}
