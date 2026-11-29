import { describe, it, expect } from 'vitest';
import { parseRateLimit, limitFromResult } from '../src/accounts/rateLimit.ts';
import { claudeEnv } from '../src/accounts/env.ts';

describe('parseRateLimit', () => {
  it('reads both unified windows (real 2.1.284 shape)', () => {
    expect(parseRateLimit({ status: 'allowed', resetsAt: 1790670000, rateLimitType: 'five_hour',
      unifiedWindows: { five_hour: { utilization: 0.07, resetsAt: 1790670000 }, seven_day: { utilization: 0.01, resetsAt: 1790827200 } } }))
      .toEqual({ status: 'allowed', window: 'five_hour', resetsAt: new Date(1790670000_000).toISOString(),
        fiveHour: { used: 0.07, resetsAt: new Date(1790670000_000).toISOString() },
        week: { used: 0.01, resetsAt: new Date(1790827200_000).toISOString() } });
  });
  it('tolerates missing/garbage fields without NaN', () => {
    expect(parseRateLimit({ status: 'rejected', rateLimitType: 'seven_day' }))
      .toEqual({ status: 'rejected', window: 'seven_day', resetsAt: null, fiveHour: null, week: null });
    expect(parseRateLimit({ unifiedWindows: { five_hour: { utilization: 'x', resetsAt: 1 }, seven_day: { utilization: 0.5 } } }))
      .toEqual({ status: 'unknown', window: null, resetsAt: null, fiveHour: null, week: null });
    expect(parseRateLimit(null)).toBeNull();
    expect(parseRateLimit('x')).toBeNull();
  });
  it('clamps utilization to 0..1', () => {
    expect(parseRateLimit({ unifiedWindows: { five_hour: { utilization: 1.3, resetsAt: 1 } } })!.fiveHour!.used).toBe(1);
  });
});

describe('limitFromResult', () => {
  it('flags an error result whose text mentions a usage limit', () => {
    expect(limitFromResult({ type: 'result', is_error: true, result: 'Claude AI usage limit reached|1790670000' }))
      .toMatchObject({ status: 'rejected' });
  });
  it('ignores successes and unrelated errors', () => {
    expect(limitFromResult({ type: 'result', is_error: false, result: 'usage limit' })).toBeNull();
    expect(limitFromResult({ type: 'result', is_error: true, result: 'boom' })).toBeNull();
    expect(limitFromResult({ type: 'assistant' })).toBeNull();
  });
});

describe('claudeEnv', () => {
  it('sets CLAUDE_CONFIG_DIR for an account and strips an inherited one for the default account', () => {
    expect(claudeEnv('/acc', { PATH: '/bin' })).toEqual({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/acc' });
    expect(claudeEnv(null, { PATH: '/bin', CLAUDE_CONFIG_DIR: '/inherited' })).toEqual({ PATH: '/bin' });
  });
  it('never passes the packaged daemon\'s Electron node mode on to claude', () => {
    expect(claudeEnv(null, { PATH: '/bin', ELECTRON_RUN_AS_NODE: '1' })).toEqual({ PATH: '/bin' });
  });
});
