// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect } from 'vitest';
import { ctxLevel, ctxPercent } from '../src/components/ctx.ts';
import { initialState, reduce, withItems } from '../src/state/reduce.ts';

describe('ctxLevel', () => {
  it('neutral < 70 %, amber 70–85 %, red ≥ 85 %', () => {
    expect(ctxLevel(139_999, 200_000)).toBe('ok');
    expect(ctxLevel(140_000, 200_000)).toBe('warn');
    expect(ctxLevel(169_999, 200_000)).toBe('warn');
    expect(ctxLevel(170_000, 200_000)).toBe('bad');
  });
});

describe('ctxPercent', () => {
  it('rounds used/window, null when unknown or not finite', () => {
    expect(ctxPercent(84_000, 200_000)).toBe(42);
    expect(ctxPercent(null, 200_000)).toBeNull();
    expect(ctxPercent(1, null)).toBeNull();
    expect(ctxPercent(NaN, 200_000)).toBeNull();
    expect(ctxPercent(1, Infinity)).toBeNull();
  });
});

describe('reducer · session.compacted', () => {
  it('appends the compact divider', () => {
    let s = { ...withItems(initialState, 's1', []), lastSeq: 0 };
    s = reduce(s, { seq: 1, at: 'x', t: 'session.compacted', sessionId: 's1' } as any);
    expect(s.items.s1).toEqual([{ kind: 'divider', seq: 1, text: '— đã compact ngữ cảnh —' }]);
  });
});
