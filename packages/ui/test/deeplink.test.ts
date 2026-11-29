import { describe, it, expect } from 'vitest';
import { sessionFromHash } from '../src/deeplink.ts';

describe('sessionFromHash', () => {
  it('reads #session=<id>', () => {
    expect(sessionFromHash('#session=abc-123')).toBe('abc-123');
  });
  it('decodes the id', () => {
    expect(sessionFromHash('#session=a%2Fb')).toBe('a/b');
  });
  it('ignores other hashes and empty ids', () => {
    expect(sessionFromHash('')).toBeNull();
    expect(sessionFromHash('#')).toBeNull();
    expect(sessionFromHash('#foo=1')).toBeNull();
    expect(sessionFromHash('#session=')).toBeNull();
  });
});
