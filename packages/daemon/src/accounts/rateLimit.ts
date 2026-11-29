import type { LimitWindow, RateLimitInfo, UsageWindow } from '@af/shared';
import type { CliLine } from '../runner/translate.ts';

const iso = (sec: unknown): string | null =>
  typeof sec === 'number' && Number.isFinite(sec) ? new Date(sec * 1000).toISOString() : null;

function win(w: any): UsageWindow | null {
  const used = w?.utilization;
  const at = iso(w?.resetsAt);
  if (typeof used !== 'number' || !Number.isFinite(used) || !at) return null;
  return { used: Math.min(1, Math.max(0, used)), resetsAt: at };
}

/** `rate_limit_info` of a stream-json `rate_limit_event` (spec §2). Missing/garbage fields become null, never NaN. */
export function parseRateLimit(info: unknown): RateLimitInfo | null {
  if (!info || typeof info !== 'object') return null;
  const i = info as Record<string, any>;
  const u = i.unifiedWindows && typeof i.unifiedWindows === 'object' ? i.unifiedWindows : {};
  const window: LimitWindow | null = i.rateLimitType === 'five_hour' || i.rateLimitType === 'seven_day' ? i.rateLimitType : null;
  return { status: typeof i.status === 'string' ? i.status : 'unknown', window, resetsAt: iso(i.resetsAt),
    fiveHour: win(u.five_hour), week: win(u.seven_day) };
}

export const LIMIT_TEXT = /usage limit|rate limit|limit reached/i;

/** Fallback signal (spec §4.5): an error `result` whose text says the account hit its limit. */
export function limitFromResult(line: CliLine): RateLimitInfo | null {
  if (line.type !== 'result' || line.is_error !== true) return null;
  const text = typeof line.result === 'string' ? line.result : '';
  return LIMIT_TEXT.test(text) ? { status: 'rejected', window: null, resetsAt: null, fiveHour: null, week: null } : null;
}
