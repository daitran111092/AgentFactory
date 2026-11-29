import { describe, it, expect } from 'vitest';
import { stateLabel } from '../src/format.ts';

describe('stateLabel', () => {
  it('labels known states and falls back to the raw state for unknown ones', () => {
    expect(stateLabel('running')).toBe('Running');
    expect(stateLabel('hologram' as any)).toBe('hologram');
  });
});
