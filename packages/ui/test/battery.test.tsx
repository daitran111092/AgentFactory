// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { AccountDTO } from '@af/shared';
import { batteryState, fmtAgo, fmtPct, fmtReset, glowLevel, level, remaining } from '../src/components/usageLevel.ts';
import { BatteryIcon } from '../src/components/BatteryIcon.tsx';

afterEach(cleanup);
const NOW = new Date(2026, 8, 29, 10, 0).getTime(); // local time, Tue 29 Sep 2026 10:00
const acc = (five: number | null, week: number | null, over: Partial<AccountDTO> = {}): AccountDTO => ({
  id: 'a', vendor: 'claude', label: 'a@x', email: 'a@x', plan: 'pro', isDefault: false, loggedIn: true, loginPending: false, sortOrder: 0,
  fiveHour: five === null ? null : { used: five, resetsAt: new Date(2026, 8, 29, 15, 0).toISOString() },
  week: week === null ? null : { used: week, resetsAt: new Date(NOW + 3 * 86400_000).toISOString() },
  usageAt: new Date(NOW - 120_000).toISOString(), limitedUntil: null, loginError: null, authExpired: false, ...over });

describe('level thresholds (remaining = 1 − used)', () => {
  it.each([[1, 'ok'], [0.6, 'ok'], [0.5999, 'warn'], [0.2, 'warn'], [0.1999, 'danger'], [0, 'danger'], [null, 'unknown']] as const)(
    'remaining %s → %s', (rem, lv) => expect(level(rem)).toBe(lv));
  it('remaining clamps', () => { expect(remaining({ used: 1.2, resetsAt: '' })).toBe(0); expect(remaining(null)).toBeNull(); });
});

describe('batteryState', () => {
  it('cells (count + colour) follow 5h; the week no longer affects the battery', () => {
    expect(batteryState(acc(0.1, 0.1), NOW)).toEqual({ cells: 3, cellLevel: 'ok', limited: false });
    expect(batteryState(acc(0.5, 0.5), NOW)).toEqual({ cells: 2, cellLevel: 'warn', limited: false });
    expect(batteryState(acc(0.9, 0.85), NOW)).toEqual({ cells: 1, cellLevel: 'danger', limited: false });
    expect(batteryState(acc(0.9, 0.1), NOW)).toEqual(batteryState(acc(0.9, 0.95), NOW));
  });
  it('unknown and limited states', () => {
    expect(batteryState(acc(null, null), NOW)).toEqual({ cells: 0, cellLevel: 'unknown', limited: false });
    expect(batteryState(acc(0.1, 0.1, { limitedUntil: new Date(NOW + 60_000).toISOString() }), NOW))
      .toEqual({ cells: 0, cellLevel: 'danger', limited: true });
    expect(batteryState(acc(0.1, 0.1, { limitedUntil: new Date(NOW - 60_000).toISOString() }), NOW).limited).toBe(false);
  });
  it('card glow follows the week, danger when limited, unknown when absent', () => {
    expect(glowLevel(acc(0.1, 0.5), NOW)).toBe('warn');
    expect(glowLevel(acc(0.9, 0.1), NOW)).toBe('ok');
    expect(glowLevel(acc(0.1, 0.9), NOW)).toBe('danger');
    expect(glowLevel(acc(0.1, null), NOW)).toBe('unknown');
    expect(glowLevel(acc(0.1, 0.1, { limitedUntil: new Date(NOW + 1).toISOString() }), NOW)).toBe('danger');
    expect(glowLevel(undefined, NOW)).toBe('unknown');
  });
});

describe('formatters', () => {
  it('pct / reset / ago', () => {
    expect(fmtPct(0.934)).toBe('93%');
    expect(fmtReset(new Date(2026, 8, 29, 15, 0).toISOString(), NOW)).toBe('15:00');
    expect(fmtReset(new Date(2026, 9, 2, 10, 0).toISOString(), NOW)).toBe('T6 10:00');
    expect(fmtReset(new Date(2026, 9, 4, 9, 5).toISOString(), NOW)).toBe('CN 09:05');
    expect(fmtAgo(new Date(NOW - 20_000).toISOString(), NOW)).toBe('vừa xong');
    expect(fmtAgo(new Date(NOW - 7 * 60_000).toISOString(), NOW)).toBe('7 phút trước');
    expect(fmtAgo(new Date(NOW - 3 * 3600_000).toISOString(), NOW)).toBe('3 giờ trước');
    expect(fmtAgo(null, NOW)).toBe('chưa có');
  });
});

describe('<BatteryIcon>', () => {
  it('exposes its state for styling and tests', () => {
    render(<BatteryIcon account={acc(0.5, 0.9)} now={NOW} />);
    const b = screen.getByTestId('battery');
    expect(b).toHaveAttribute('data-cells', '2');
    expect(b).toHaveAttribute('data-cell-level', 'warn');
    expect(b).not.toHaveAttribute('data-rim-level');
    expect(b.querySelector('.rim')).toHaveAttribute('stroke-width', '1.5');
    expect(b.querySelectorAll('.cell.on')).toHaveLength(2);
  });
  it('titles the icon with both windows and freshness', () => {
    render(<BatteryIcon account={acc(0.07, 0.01)} now={NOW} />);
    expect(screen.getByTestId('battery').getAttribute('aria-label')).toMatch(/5h: Remain 93% · reset 15:00.*Tuần: Remain 99%.*2 phút trước/s);
  });
  it('unknown usage draws a dashed rim', () => {
    render(<BatteryIcon account={acc(null, null)} now={NOW} />);
    expect(screen.getByTestId('battery').querySelector('.rim')).toHaveAttribute('stroke-dasharray');
  });
});
