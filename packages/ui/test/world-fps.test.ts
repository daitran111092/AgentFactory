// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FRAME_MS, frameInterval, makeFrameLoop } from '../src/three/world.ts';

/** Fake clock + rAF: `run(ms)` fires queued callbacks every 1000/60 ms. */
let now = 0, cbs: FrameRequestCallback[] = [], hidden = false, focused = true;
const run = (ms: number) => { const end = now + ms; while (now < end) { now += 1000 / 60; const q = cbs; cbs = []; q.forEach((cb) => cb(now)); } };
beforeEach(() => {
  now = 1000; cbs = []; hidden = false; focused = true;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cbs.push(cb); return cbs.length; });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => { cbs = []; });
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
});
afterEach(() => vi.restoreAllMocks());

const start = (moving: boolean) => {
  const draw = vi.fn(); const onError = vi.fn();
  const loop = makeFrameLoop(draw, onError); loop.setMoving(moving); loop.kick();
  return { loop, draw, onError };
};

describe('3D frame budget', () => {
  it('frameInterval: 30 fps moving, 5 fps idle', () => {
    expect(frameInterval(true)).toBeCloseTo(33.3, 1); expect(frameInterval(true)).toBe(FRAME_MS);
    expect(frameInterval(false)).toBe(200);
  });
  it('a non-moving world draws ≤ 5 frames per second, a moving one ≤ 30 (+ the first, immediate draw)', () => {
    const idle = start(false); run(1000);
    expect(idle.draw.mock.calls.length).toBeLessThanOrEqual(5); expect(idle.draw.mock.calls.length).toBeGreaterThanOrEqual(3);
    cbs = []; const busy = start(true); run(1000);
    expect(busy.draw.mock.calls.length).toBeLessThanOrEqual(31); expect(busy.draw.mock.calls.length).toBeGreaterThanOrEqual(25);
  });
  it('a hidden document draws nothing; it resumes on kick', () => {
    hidden = true; const l = start(true); run(1000);
    expect(l.draw).not.toHaveBeenCalled();
    hidden = false; l.loop.kick(); run(100);
    expect(l.draw).toHaveBeenCalled();
  });
  it('setMoving(true) from idle draws on the very next rAF', () => {
    const l = start(false); run(1000);
    run(20);                                                         // mid-interval
    const n = l.draw.mock.calls.length;
    l.loop.setMoving(true);
    const q = cbs; cbs = []; now += 1; q.forEach((cb) => cb(now));
    expect(l.draw.mock.calls.length).toBe(n + 1);
  });
  it('an unfocused window holds the frame; a throwing frame reports once and stops', () => {
    focused = false; const l = start(true); run(500);
    expect(l.draw).toHaveBeenCalledTimes(1);
    focused = true; l.loop.kick(); run(100); expect(l.draw.mock.calls.length).toBeGreaterThan(1);
    cbs = []; const bad = vi.fn(() => { throw new Error('boom'); }); const err = vi.fn();
    const b = makeFrameLoop(bad, err); b.kick(); run(500);
    expect(err).toHaveBeenCalledWith('boom'); expect(bad).toHaveBeenCalledTimes(1);
  });
  it('repeated setMoving(true) while unfocused never redraws the held frame; focus resumes', () => {
    focused = false; const l = start(true); run(100);
    expect(l.draw).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 120; i++) { l.loop.setMoving(true); run(1000 / 60); }
    expect(l.draw).toHaveBeenCalledTimes(1);
    l.loop.setMoving(false); l.loop.setMoving(true); run(500);      // an idle -> moving edge while unfocused also stays held
    expect(l.draw).toHaveBeenCalledTimes(1);
    focused = true; l.loop.kick(); run(100); expect(l.draw.mock.calls.length).toBeGreaterThan(1);
  });
});
