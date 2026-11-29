import { describe, it, expect } from 'vitest';
import { checkBridgeSecret, makeAccessVerifier } from '../src/auth.ts';

describe('checkBridgeSecret', () => {
  it('accepts exact match, rejects mismatch/missing', () => {
    expect(checkBridgeSecret('abc', 'abc')).toBe(true);
    expect(checkBridgeSecret('abc', 'abd')).toBe(false);
    expect(checkBridgeSecret(undefined, 'abc')).toBe(false);
    expect(checkBridgeSecret('éé', 'abc')).toBe(false); // non-ascii length mismatch must not throw
  });
});

describe('makeAccessVerifier (local/test mode: no team domain)', () => {
  it('accepts only the configured test token', async () => {
    process.env.RELAY_TEST_TOKEN = 'secret-test';
    try {
      const verify = makeAccessVerifier({ accessTeamDomain: null, accessAud: null });
      expect(await verify('secret-test')).toBe(true);
      expect(await verify('nope')).toBe(false);
      expect(await verify(undefined)).toBe(false);
    } finally { delete process.env.RELAY_TEST_TOKEN; }
  });
});
