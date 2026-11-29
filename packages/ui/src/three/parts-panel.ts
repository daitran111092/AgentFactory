// Parts panel thumbnails (spec decision 8): its own hero actor (its hero profile), one mini scene per task cell holding that task's part,
// drawn into the cell's rect with the main renderer (scissor + viewport) after the composer — no extra WebGL context.
import * as THREE from 'three';
import { makeHero, type RocketActor } from './actors/rocket.ts';
import { HEROES, type HeroProfile } from './heroes.ts';
import type { PanelCell } from './panel-state.ts';

/** Px, top-left origin (CSS px: three applies the pixel ratio). */
export interface Rect { x: number; y: number; w: number; h: number }
export interface PartsPanel { sync(n: number, cells: PanelCell[] | null, t: number, still: boolean): void; draw(renderer: THREE.WebGLRenderer, rects: Rect[], canvasH: number): void; dispose(): void }

export function makePartsPanel(template: THREE.Object3D, profile: HeroProfile = HEROES[0]): PartsPanel {
  const rocket: RocketActor = makeHero(template, profile);
  const light = () => { const g = new THREE.Group(); g.add(new THREE.HemisphereLight('#e0fbff', '#0f1420', 1.4)); const d = new THREE.DirectionalLight('#ffffff', 1.6); d.position.set(1, 2, 3); g.add(d); return g; };
  let n = 0, cells: PanelCell[] = [];
  const scenes: { scene: THREE.Scene; cam: THREE.PerspectiveCamera; holder: THREE.Group }[] = [];
  const ensure = (count: number) => {
    if (count === n) return;
    n = count; rocket.setParts(n);
    for (const s of scenes) s.scene.clear();
    scenes.length = 0;
    for (let i = 1; i <= n; i++) {
      const scene = new THREE.Scene(); scene.add(light());
      const holder = new THREE.Group(); scene.add(holder);
      const cam = new THREE.PerspectiveCamera(30, 1, 0.01, 20);
      scenes.push({ scene, cam, holder });
      const g = rocket.part(i);
      if (g.parent && g.parent !== rocket.root) continue;                    // tasks sharing a chunk share its group: the first cell owns it
      holder.add(g);
      const box = new THREE.Box3().setFromObject(g); const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
      g.position.sub(c);                                                     // centre the part in its cell
      const r = Math.max(size.x, size.y, size.z) * 0.6 + 0.02;
      cam.position.set(0, r * 0.35, r / Math.tan(THREE.MathUtils.degToRad(15)) * 1.05); cam.lookAt(0, 0, 0);
    }
  };
  return {
    sync(count, next, t, still) {
      cells = next ?? [];
      if (!next) return;
      ensure(count);
      for (const c of cells) {
        rocket.look(c.i, c.look);
        rocket.glow(c.i, c.look === 'final' ? 1 : 0);
        const s = scenes[c.i - 1]; if (s && !still) s.holder.rotation.y = t * 0.6 + c.i;
      }
      rocket.tick(still ? 0 : t);
    },
    draw(renderer, rects, canvasH) {
      if (!cells.length) return;
      const auto = renderer.autoClear; renderer.autoClear = false; renderer.setScissorTest(true);
      cells.forEach((c, idx) => {
        const r = rects[idx], s = scenes[c.i - 1]; if (!r || !s || !c.present || !s.holder.children.length) return;
        const y = canvasH - r.y - r.h;                                       // GL viewport / scissor are bottom-left based
        renderer.setViewport(r.x, y, r.w, r.h); renderer.setScissor(r.x, y, r.w, r.h);
        s.cam.aspect = r.w / r.h; s.cam.updateProjectionMatrix();
        renderer.clearDepth(); renderer.render(s.scene, s.cam);
      });
      renderer.setScissorTest(false); renderer.autoClear = auto;
    },
    dispose() { rocket.dispose(); for (const s of scenes) s.scene.clear(); scenes.length = 0; },
  };
}
