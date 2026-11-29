import { describe, it, expect } from 'vitest';
import { Quality } from '../src/three/quality.ts';

describe('Quality', () => {
  it('starts full; slow frames drop bloom first, then cloud points; fast frames do not climb back', () => {
    const q = new Quality();
    expect([q.bloom, q.cloudPoints]).toEqual([true, 24000]);
    for (let i = 0; i < 120; i++) q.frame(16);
    expect([q.bloom, q.cloudPoints]).toEqual([true, 24000]);
    for (let i = 0; i < 120; i++) q.frame(40);
    expect(q.bloom).toBe(false);
    for (let i = 0; i < 120; i++) q.frame(40);
    expect(q.cloudPoints).toBe(12000);
    for (let i = 0; i < 240; i++) q.frame(40);
    expect(q.cloudPoints).toBe(6000);
    for (let i = 0; i < 240; i++) q.frame(10);
    expect(q.cloudPoints).toBe(6000);
  });

  it('measures against a capped frame budget: 30 fps frames are not slow, sub-24 fps frames are', () => {
    const q = new Quality(1000 / 30 * 1.25);
    for (let i = 0; i < 600; i++) q.frame(1000 / 30);
    expect([q.bloom, q.cloudPoints]).toEqual([true, 24000]);
    for (let i = 0; i < 120; i++) q.frame(50);
    expect(q.bloom).toBe(false);
  });
});
