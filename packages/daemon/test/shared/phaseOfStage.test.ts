import { describe, it, expect } from 'vitest';
import { phaseOfStage } from '@af/shared';

describe('phaseOfStage', () => {
  it('maps S1–S9 to inception', () => {
    expect(phaseOfStage('S1')).toBe('inception');
    expect(phaseOfStage('S9')).toBe('inception');
  });
  it('maps S10–S15 (incl. S10b, S14a/b/c) to construction', () => {
    for (const s of ['S10', 'S10b', 'S11', 'S12', 'S13', 'S14', 'S14a', 'S14b', 'S14c', 'S15'] as const) {
      expect(phaseOfStage(s)).toBe('construction');
    }
  });
  it('maps S16–S17 to uat', () => {
    expect(phaseOfStage('S16')).toBe('uat');
    expect(phaseOfStage('S17')).toBe('uat');
  });
});
