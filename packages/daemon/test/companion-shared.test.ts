import { describe, it, expect } from 'vitest';
import { parseEnvelope, isCompanionKind } from '@af/shared';

describe('companion shared', () => {
  const ok = { kind: 'today', generatedAt: '2026-11-29T01:00:00.000Z', data: {} };
  it('parses a matching envelope', () => { expect(parseEnvelope('today', ok)).toEqual(ok); });
  it('rejects kind mismatch', () => { expect(() => parseEnvelope('tray', ok)).toThrow(/bad envelope/); });
  it('rejects bad generatedAt', () => { expect(() => parseEnvelope('today', { ...ok, generatedAt: 'nope' })).toThrow(/bad envelope/); });
  it('rejects non-object data', () => {
    expect(() => parseEnvelope('today', { ...ok, data: [] })).toThrow(/bad envelope/);
    expect(() => parseEnvelope('today', null)).toThrow(/bad envelope/);
  });
  it('isCompanionKind', () => { expect(isCompanionKind('agents')).toBe(true); expect(isCompanionKind('x')).toBe(false); });
});
