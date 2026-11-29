import { describe, it, expect } from 'vitest';
import { GLYPH_PALETTE, UNZONED, zoneGlyph } from '@af/shared';

describe('zoneGlyph', () => {
  it('is stable for the same key', () => {
    expect(zoneGlyph('sales-core')).toEqual(zoneGlyph('sales-core'));
  });
  it('matches known FNV-1a values (map and sidebar must agree forever)', () => {
    expect(zoneGlyph('sales-core')).toEqual({ shape: 'square', color: '#60A5FA' });
    expect(zoneGlyph('core-platform')).toEqual({ shape: 'star', color: '#F5C451' });
    expect(zoneGlyph('web-portal')).toEqual({ shape: 'star', color: '#F87171' });
  });
  it('UNZONED is a fixed muted circle', () => {
    expect(zoneGlyph(UNZONED)).toEqual({ shape: 'circle', color: '#7b89a8' });
  });
  it('always returns an allowed shape and palette colour', () => {
    for (const k of ['', 'a', 'Playground', 'x'.repeat(300), 'Zone Tiếng Việt']) {
      const g = zoneGlyph(k);
      expect(['circle', 'square', 'star', 'windmill']).toContain(g.shape);
      expect(GLYPH_PALETTE).toContain(g.color);
    }
  });
});
