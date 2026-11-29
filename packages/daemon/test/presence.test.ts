import { describe, it, expect, beforeEach } from 'vitest';
import { PresenceService, type PresenceValue } from '../src/presence/service.ts';

let t: number, writes: PresenceValue[], p: PresenceService;
const iso = (ms: number) => new Date(ms).toISOString();
const last = () => writes[writes.length - 1];

beforeEach(() => {
  t = Date.parse('2026-11-28T08:00:00.000Z');
  writes = [];
  p = new PresenceService({ write: (v) => writes.push(JSON.parse(v)), now: () => t });
});

describe('PresenceService', () => {
  it('writes the reporting client value with an ISO millis `at`', () => {
    p.report('A', 'X', true);
    expect(writes).toEqual([{ sessionId: 'X', focused: true, at: '2026-11-28T08:00:00.000Z' }]);
  });

  it('a blurred tab does not override another focused tab', () => {
    p.report('A', 'X', true);
    t += 1000;
    p.report('B', 'Y', false);
    expect(writes).toHaveLength(1);
    expect(last()).toMatchObject({ sessionId: 'X', focused: true });
  });

  it('the latest focused client wins when focus moves between tabs', () => {
    p.report('A', 'X', true);
    t += 1000; p.report('B', 'Y', true);
    expect(last()).toMatchObject({ sessionId: 'Y', focused: true });
    t += 1000; p.report('B', 'Y', false);
    // A still claims focus (it has not reported a blur yet), so it is the focused client
    expect(last()).toMatchObject({ sessionId: 'X', focused: true });
    t += 1000; p.report('A', 'X', false);
    expect(last()).toMatchObject({ sessionId: 'X', focused: false, at: iso(t) });
  });

  it('no focused client → focused false', () => {
    p.report('A', 'X', true);
    t += 1000; p.report('A', null, false);
    expect(last()).toEqual({ sessionId: null, focused: false, at: iso(t) });
  });

  it('disconnect of the focused client counts as not focused', () => {
    p.report('A', 'X', true);
    t += 1000; p.disconnect('A');
    expect(last()).toEqual({ sessionId: 'X', focused: false, at: iso(t) });
    t += 1000; p.disconnect('A'); // unknown/already gone: no-op
    expect(writes).toHaveLength(2);
  });

  it('disconnect of the focused tab falls back to another focused tab', () => {
    p.report('A', 'X', true);
    t += 1000; p.report('B', 'Y', true);
    t += 1000; p.disconnect('B');
    expect(last()).toMatchObject({ sessionId: 'X', focused: true });
  });

  it('heartbeat with an unchanged value only refreshes `at`, at most once per 30 s', () => {
    p.report('A', 'X', true);
    t += 10_000; p.report('A', 'X', true);
    expect(writes).toHaveLength(1);
    t += 20_000; p.report('A', 'X', true);
    expect(writes).toHaveLength(2);
    expect(last()).toEqual({ sessionId: 'X', focused: true, at: iso(t) });
  });

  it('a value change is written immediately even inside the 30 s window', () => {
    p.report('A', 'X', true);
    t += 500; p.report('A', 'Y', true);
    expect(writes).toHaveLength(2);
    expect(last()).toMatchObject({ sessionId: 'Y' });
  });

  it('the current value is readable', () => {
    expect(p.current()).toBeNull();
    p.report('A', 'X', true);
    expect(p.current()).toEqual({ sessionId: 'X', focused: true, at: iso(t) });
  });
});
