import { describe, it, expect } from 'vitest';
import { t, setLocale, locale, type MessageKey } from '@af/shared';

describe('i18n', () => {
  it('replaces a single param', () => {
    expect(t('time.minutesAgo', { n: 5 })).toBe('5m ago');
  });
  it('replaces two params', () => {
    expect(t('time.hoursMinutes', { h: 2, m: 41 })).toBe('2h 41m');
  });
  it('keeps an unknown/missing placeholder', () => {
    expect(t('time.hoursMinutes', { h: 1 })).toBe('1h {m}m');
  });
  it('returns the key when missing', () => {
    expect(t('nope.missing' as MessageKey)).toBe('nope.missing');
  });
  it('falls back to en for an unknown locale', () => {
    setLocale('xx');
    expect(locale()).toBe('en');
  });
});
