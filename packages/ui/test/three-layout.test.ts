import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { PANEL, panelCells, heroArea, heroView, heroSpan, frameBetween, engineerScale, HERO_FILL, HERO_FILL_TOWER, HERO_TILT_DEG, ENGINEER_HERO, ROCKET_H, ROCKET_HEADROOM } from '../src/three/layout.ts';
import { CHAT_FRAC } from '../src/components/wf-layout.ts';

const project = (w: number, h: number, v: { pos: THREE.Vector3; look: THREE.Vector3 }, p: THREE.Vector3) => {
  const cam = new THREE.PerspectiveCamera(38, 1, 0.01, 80); const a = heroArea(w);
  frameBetween(cam, w, h, a.left, a.right); cam.position.copy(v.pos); cam.lookAt(v.look); cam.updateMatrixWorld(true);
  const n = p.clone().project(cam); return { x: (n.x + 1) / 2 * w, y: (1 - n.y) / 2 * h };
};

const PAD_R = 0.664, PAD_TOP = 0.197;                                  // the real pad (measured in the browser)
const SPAN = { bottom: 0, top: PAD_TOP + ROCKET_H + ROCKET_HEADROOM };
const EXTENT = { left: -PAD_R, right: PAD_R };

describe('hero framing (spec decision 6)', () => {
  it.each([[1500, 820], [1920, 1080]])('%ix%i (width not binding): the span fills ≈ 70%% of the height, centred between chat and panel', (w, h) => {
    const v = heroView(w, h, 38, SPAN, EXTENT);
    const lo = project(w, h, v, new THREE.Vector3(0, SPAN.bottom, 0)), hi = project(w, h, v, new THREE.Vector3(0, SPAN.top, 0));
    expect((lo.y - hi.y) / h).toBeGreaterThan(HERO_FILL - 0.06); expect((lo.y - hi.y) / h).toBeLessThan(HERO_FILL + 0.06);
    const a = heroArea(w); expect(Math.abs(lo.x - (a.left + a.right) / 2)).toBeLessThan(w * 0.02);
  });
  it.each([[1500, 820], [1280, 800], [1000, 700], [1200, 900], [600, 400], [1920, 1080]])('%ix%i: engineer and pad rim stay between the chat edge and the panel', (w, h) => {
    const v = heroView(w, h, 38, SPAN, EXTENT), a = heroArea(w);
    expect(project(w, h, v, new THREE.Vector3(ENGINEER_HERO.x, 0, ENGINEER_HERO.z)).x).toBeGreaterThanOrEqual(a.left);
    for (let k = 0; k < 64; k++) {
      const t = (k / 64) * Math.PI * 2;
      for (const y of [0, PAD_TOP]) {
        const p = project(w, h, v, new THREE.Vector3(Math.cos(t) * PAD_R, y, Math.sin(t) * PAD_R));
        expect(p.x).toBeGreaterThanOrEqual(a.left); expect(p.x).toBeLessThanOrEqual(a.right);
      }
    }
  });
});

describe('hero camera looks slightly down at the pad (hero polish 4)', () => {
  it('HERO_TILT_DEG pitches ≈ 15° down', () => { expect(HERO_TILT_DEG).toBeLessThan(-10); expect(HERO_TILT_DEG).toBeGreaterThan(-20); });
  it.each([[1500, 820], [1000, 700], [1920, 1080]])('%ix%i: the camera sits above the look point and the pad top, and the pad top reads as an ellipse', (w, h) => {
    const v = heroView(w, h, 38, SPAN, EXTENT), dir = v.look.clone().sub(v.pos);
    expect(THREE.MathUtils.radToDeg(Math.atan2(dir.y, Math.hypot(dir.x, dir.z)))).toBeCloseTo(HERO_TILT_DEG, 6);
    expect(v.pos.y).toBeGreaterThan(v.look.y); expect(v.pos.y).toBeGreaterThan(PAD_TOP);
    const front = project(w, h, v, new THREE.Vector3(0, PAD_TOP, PAD_R)), back = project(w, h, v, new THREE.Vector3(0, PAD_TOP, -PAD_R));
    expect(front.y - back.y).toBeGreaterThan(0.03 * h);                // the far rim shows above the near rim: top surface visible
    expect(project(w, h, v, new THREE.Vector3(0, 0, PAD_R)).y).toBeLessThanOrEqual(h);   // the near rim, on the floor, stays on screen
    expect(project(w, h, v, new THREE.Vector3(ENGINEER_HERO.x, 0, ENGINEER_HERO.z)).y).toBeLessThanOrEqual(0.97 * h);   // so does the engineer's feet
  });
});

describe('hero framing with the tower up (finish / ready)', () => {
  // The real tower at full rise, content units (measured in the browser): its column top spans x −0.72 … −0.50, z −0.15 … 0.13 at y 1.465.
  const T = { top: 1.465 };
  const tops = [-0.72, -0.5].flatMap((x) => [-0.15, 0.13].map((z) => new THREE.Vector3(x, T.top, z)));
  it('no tower: the rocket span at HERO_FILL; the fill eases up as the tower passes the nose, continuous', () => {
    expect(heroSpan(PAD_TOP).top).toBeCloseTo(SPAN.top, 9); expect(heroSpan(PAD_TOP).fill).toBe(HERO_FILL);
    expect(heroSpan(PAD_TOP, 0.5)).toEqual(heroSpan(PAD_TOP));                         // still under the nose
    expect(heroSpan(PAD_TOP, PAD_TOP + ROCKET_H + 1e-6).fill).toBeCloseTo(HERO_FILL, 4);
    expect(heroSpan(PAD_TOP, T.top).top).toBeCloseTo(T.top + ROCKET_HEADROOM, 9); expect(heroSpan(PAD_TOP, T.top).fill).toBeCloseTo(HERO_FILL_TOWER, 9);
  });
  it.each([[1500, 820], [1280, 800], [1000, 700], [1920, 1080], [1200, 900]])('%ix%i: the tower top stays below the crumbs and chips; the rocket stays the subject', (w, h) => {
    const sp = heroSpan(PAD_TOP, T.top), v = heroView(w, h, 38, sp, EXTENT, sp.fill);
    for (const c of tops) expect(project(w, h, v, c).y).toBeGreaterThanOrEqual(0.11 * h);
    const lo = project(w, h, v, new THREE.Vector3(0, PAD_TOP, 0)), hi = project(w, h, v, new THREE.Vector3(0, PAD_TOP + ROCKET_H, 0));
    expect((lo.y - hi.y) / h).toBeGreaterThan(0.4);
  });
});

describe('panelCells (spec decision 8)', () => {
  it.each([[1, 1400, 800], [3, 1400, 800], [8, 1000, 700], [20, 1400, 800], [5, 600, 400]])('n=%i at %ix%i: inside the canvas, right of the chat, no overlap', (n, w, h) => {
    const c = panelCells(n, w, h);
    expect(c).toHaveLength(n);
    for (const r of c) { expect(r.x).toBeGreaterThanOrEqual(CHAT_FRAC * w); expect(r.x + r.w).toBeLessThanOrEqual(w); expect(r.y).toBeGreaterThanOrEqual(PANEL.top - 1); expect(r.y + r.h).toBeLessThanOrEqual(h); expect(r.h).toBeGreaterThan(0); }
    for (let i = 1; i < n; i++) expect(c[i].y).toBeGreaterThanOrEqual(c[i - 1].y + c[i - 1].h);
  });
});

describe('engineer (spec decision 7)', () => {
  it('stands a tenth of the rocket', () => { expect(engineerScale(1.8, ROCKET_H) * 1.8).toBeCloseTo(0.098); });
});
