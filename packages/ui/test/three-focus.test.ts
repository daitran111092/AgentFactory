import { describe, it, expect } from 'vitest';
import { Focus } from '../src/three/focus.ts';
import { turnToward, zoomStep, ZOOM_MIN, ZOOM_MAX } from '../src/three/layout.ts';
import { pickHeroView, cloudView } from '../src/three/world.ts';
import type { StageView } from '../src/components/Workflow3D.tsx';

describe('Focus', () => {
  it('faces the stage whose scene started last, holding ≥ 4 s', () => {
    const f = new Focus();
    expect(f.update(0, [{ rootId: 'a', startedAt: 0, running: true }])).toBe('a');
    expect(f.update(1, [{ rootId: 'a', startedAt: 0, running: true }, { rootId: 'b', startedAt: 1, running: true }])).toBe('a');
    expect(f.update(4.5, [{ rootId: 'a', startedAt: 0, running: true }, { rootId: 'b', startedAt: 1, running: true }])).toBe('b');
  });
  it('a pinned stage wins until unpinned; a vanished pin is dropped', () => {
    const f = new Focus(); f.pin('a');
    expect(f.update(10, [{ rootId: 'a', startedAt: 0, running: false }, { rootId: 'b', startedAt: 9, running: true }])).toBe('a');
    expect(f.update(11, [{ rootId: 'b', startedAt: 9, running: true }])).toBe('b');
    expect(f.pinned).toBeNull();
  });
  it('nothing running: the newest stage', () => {
    expect(new Focus().update(0, [{ rootId: 'a', startedAt: 0, running: false }, { rootId: 'b', startedAt: 0, running: false }])).toBe('b');
    expect(new Focus().update(0, [])).toBeNull();
  });
});

describe('layout', () => {
  it('turnToward takes the short way round and caps the step', () => {
    expect(turnToward(0, 1, 0.25)).toBeCloseTo(0.25);
    expect(turnToward(3, -3, 10)).toBeCloseTo(-3 + 2 * Math.PI);   // across ±π
    expect(turnToward(1, 1.1, 0.5)).toBeCloseTo(1.1);
  });
});

describe('pickHeroView: one hero stage (spec decision 6)', () => {
  const view = (id: string, focused: boolean): StageView => ({ ...cloudView({ running: false, wait: false }), state: { ...cloudView({ running: false, wait: false }).state, rootId: id }, focused });
  it('the focused stage, else the newest; none for no stages', () => {
    expect(pickHeroView([view('a', false), view('b', true), view('c', false)])?.state.rootId).toBe('b');
    expect(pickHeroView([view('a', false), view('b', false), view('c', false)])?.state.rootId).toBe('c');
    expect(pickHeroView([])).toBeNull();
  });
});

describe('zoomStep', () => {
  it('wheel up zooms in, down zooms out, clamped; a huge trackpad delta is one bounded step', () => {
    expect(zoomStep(1, -100)).toBeLessThan(1);
    expect(zoomStep(1, 100)).toBeGreaterThan(1);
    expect(zoomStep(1, 0)).toBe(1);
    let z = 1; for (let i = 0; i < 50; i++) z = zoomStep(z, -200); expect(z).toBe(ZOOM_MIN);
    for (let i = 0; i < 50; i++) z = zoomStep(z, 200); expect(z).toBe(ZOOM_MAX);
    expect(zoomStep(1.5, -1e6)).toBeCloseTo(1.5 * Math.exp(-1));
  });
});
