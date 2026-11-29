// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { BLOOM, makeBackdrop } from '../src/three/look.ts';
import { makeFloor } from '../src/three/fx/floor.ts';
import { GLYPHS, RAIN_TOP, Rain, rainColumns } from '../src/three/fx/rain.ts';
import { PANEL, panelCells } from '../src/three/layout.ts';

describe('hologram look (spec #9)', () => {
  it('bloom is the hologram strength/radius', () => { expect(BLOOM.strength).toBe(0.7); expect(BLOOM.radius).toBe(0.4); });
  it('backdrop is an sRGB canvas texture', () => {
    const t = makeBackdrop(1 / 3);
    expect(t).toBeInstanceOf(THREE.CanvasTexture);
    expect(t.colorSpace).toBe(THREE.SRGBColorSpace);
  });
  it('floor: transparent additive-safe shader disc; rings move unless still; radius follows the arc', () => {
    const f = makeFloor();
    const m = f.mesh.material as THREE.ShaderMaterial;
    expect(m.transparent).toBe(true); expect(m.depthWrite).toBe(false);
    f.update(1, false); const t1 = m.uniforms.t.value; f.update(1, true);
    expect(m.uniforms.t.value).toBe(t1);
    f.setRadius(5); expect(m.uniforms.uRadius.value).toBe(5);
    f.dispose();
  });
  it('floor: grid only — no per-stage ring uniforms', () => {
    const f = makeFloor(); const u = (f.mesh.material as THREE.ShaderMaterial).uniforms;
    expect(u.uCenters).toBeUndefined(); expect((f as { setCenters?: unknown }).setCenters).toBeUndefined(); f.dispose();
  });
  it('rain columns only right of the chat, on the glyph grid', () => {
    const cols = rainColumns(1200, 15, 1 / 3, () => 0.5);
    expect(cols.length).toBeGreaterThan(0);
    for (const c of cols) { expect(c.x).toBeGreaterThanOrEqual(400); expect(c.x % 15).toBe(0); }
    expect(GLYPHS).toContain('ア'); expect(GLYPHS).toContain('F');
  });
  it('rain never draws over the parts panel column at the right edge (final review M3)', () => {
    const right = PANEL.width + 2 * PANEL.margin;
    const cols = rainColumns(1200, 15, 1 / 3, () => 0.5, 0, right);
    expect(cols.length).toBeGreaterThan(0);
    for (const c of cols) { expect(c.x).toBeGreaterThanOrEqual(400); expect(c.x + 15).toBeLessThanOrEqual(1200 - right); }
    expect(Math.max(...cols.map((c) => c.x))).toBeGreaterThan(1200 - right - 30);   // up to the panel, not short of it
    const xs: number[] = [];
    const g = { clearRect() {}, setTransform() {}, fillText(_t: string, x: number) { xs.push(x); }, font: '', fillStyle: '' };
    let i = 0; const seq = [0.5, 0.5, 0.1];                                  // per column: head on screen, speed, on
    const spy = vi.spyOn(Math, 'random').mockImplementation(() => seq[i++ % 3]);
    const rain = new Rain({ getContext: () => g, width: 0, height: 0 } as unknown as HTMLCanvasElement, 1 / 3, right);
    rain.resize(1200, 600, 1); rain.step(0.033, { still: true, enabled: true });
    spy.mockRestore();
    expect(xs.length).toBeGreaterThan(0);
    for (const x of xs) expect(x + 15).toBeLessThanOrEqual(1200 - right);
    const panel = panelCells(3, 1200, 600)[0];
    for (const x of xs) expect(x + 15).toBeLessThanOrEqual(panel.x);
  });
  it('rain draws on the first / frozen frame and nothing when disabled', () => {
    let i = 0; const seq = [0.5, 0.5, 0.1];   // per column: y -> 100 (its trail crosses the top strip), v, on
    const spy = vi.spyOn(Math, 'random').mockImplementation(() => seq[i++ % 3]);
    let n = 0; const ys: number[] = [];
    const g = { clearRect() {}, setTransform() {}, fillText(_t: string, _x: number, y: number) { n++; ys.push(y); }, font: '', fillStyle: '' };
    const canvas = { getContext: () => g, width: 0, height: 0 } as unknown as HTMLCanvasElement;
    const rain = new Rain(canvas, 1 / 3); rain.resize(1200, 600, 1);
    rain.step(0.033, { still: true, enabled: true }); expect(n).toBeGreaterThanOrEqual(1);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(RAIN_TOP);   // never under the crumbs / HUD strip
    n = 0; rain.step(0.033, { still: false, enabled: false }); expect(n).toBe(0);
    spy.mockRestore();
  });
});
