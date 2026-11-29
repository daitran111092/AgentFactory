import { describe, it, expect, vi } from 'vitest';

// Re-tune every Gundam constant: Destiny's profile must not move (final review #2).
vi.mock('../src/three/rig.ts', async (orig) => {
  const rig = await orig<typeof import('../src/three/rig.ts')>();
  return { ...rig, GUNDAM: { ...rig.GUNDAM, smallMaxTris: 9, footBand: 9, footR: 9, footLen: 9, backZ: 9, wideSpan: 9, hoverH: 9 } };
});

describe('Destiny profile is its own numbers (final review #2)', () => {
  it('keeps smallMaxTris, gear, feet jets and hover when the Gundam is re-tuned', async () => {
    const { HERO_PROFILE } = await import('../src/three/heroes.ts');
    const d = HERO_PROFILE.destiny;
    expect(HERO_PROFILE.gundam.smallMaxTris).toBe(9);   // the mock took effect
    expect(d.smallMaxTris).toBe(1000); expect(d.gear).toEqual({ backZ: -0.1, wideSpan: 0.5 }); expect(d.hoverH).toBe(0.12);
    expect(d.jets).toEqual({ kind: 'feet', band: 0.15, r: 0.055, len: 0.156 });
  });
});
