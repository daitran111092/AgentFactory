import { t, type AccountDTO, type UsageWindow } from '@af/shared';

export type Level = 'ok' | 'warn' | 'danger' | 'unknown';
export interface BatteryState { cells: number; cellLevel: Level; limited: boolean }

export const remaining = (w: UsageWindow | null): number | null => (w ? Math.min(1, Math.max(0, 1 - w.used)) : null);

/** Spec §5.2: ≥60% ok, ≥20% warn, <20% danger — on what is LEFT. */
export function level(rem: number | null): Level {
  if (rem === null) return 'unknown';
  if (rem >= 0.6) return 'ok';
  if (rem >= 0.2) return 'warn';
  return 'danger';
}

const CELLS: Record<Level, number> = { ok: 3, warn: 2, danger: 1, unknown: 0 };

export const isLimited = (a: AccountDTO, now = Date.now()) => !!a.limitedUntil && Date.parse(a.limitedUntil) > now;

export function batteryState(a: AccountDTO, now = Date.now()): BatteryState {
  if (isLimited(a, now)) return { cells: 0, cellLevel: 'danger', limited: true };
  const cellLevel = level(remaining(a.fiveHour));
  return { cells: CELLS[cellLevel], cellLevel, limited: false };
}

/** Card border + glow follow the WEEKLY window (the battery itself shows the 5h one). */
export function glowLevel(a: AccountDTO | undefined, now = Date.now()): Level {
  if (!a) return 'unknown';
  return isLimited(a, now) ? 'danger' : level(remaining(a.week));
}

export const fmtPct = (rem: number) => `${Math.round(rem * 100)}%`;
const pad = (n: number) => String(n).padStart(2, '0');
const DOW = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

export function fmtReset(iso: string, now = Date.now()): string {
  const d = new Date(iso), n = new Date(now);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === n.toDateString() ? hm : `${DOW[d.getDay()]} ${hm}`;
}

/** Time left until `iso`: "(Xd Yh)" from one day out, else "(Yh Zm)"; '' once reached. */
export function fmtCountdown(iso: string, now = Date.now()): string {
  const ms = Date.parse(iso) - now;
  if (ms <= 0) return '';
  const m = Math.floor(ms / 60_000);
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  return d > 0 ? `(${d}d ${h}h)` : `(${h}h ${m % 60}m)`;
}

export function fmtAgo(iso: string | null, now = Date.now()): string {
  if (!iso) return t('time.none');
  const m = Math.floor((now - Date.parse(iso)) / 60_000);
  if (m < 1) return t('time.justNow');
  if (m < 60) return t('time.minutesAgo', { n: m });
  return t('time.hoursAgo', { n: Math.floor(m / 60) });
}

/** Tooltip / aria text shared by the icon and the card. */
export function usageSummary(a: AccountDTO, now = Date.now()): string {
  const line = (name: string, w: UsageWindow | null) =>
    w ? `${name}: Remain ${fmtPct(remaining(w)!)} · reset ${fmtReset(w.resetsAt, now)}` : t('usage.noData', { name });
  const head = isLimited(a, now) ? `${t('usage.limitHit', { time: fmtReset(a.limitedUntil!, now) })}\n` : '';
  return `${head}${line('5h', a.fiveHour)}\n${line(t('usage.week'), a.week)}\n${t('usage.updated', { ago: fmtAgo(a.usageAt, now) })}`;
}
