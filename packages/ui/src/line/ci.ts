import { t, type CiState, type LinePr } from '@af/shared';
import type { Tone } from './types.ts';

export function elapsed(since: string | null, now: number): string {
  if (!since) return '';
  const ms = now - Date.parse(since);
  if (!Number.isFinite(ms)) return '';
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m ${r}s`;
}

/** Worst first (spec ci-status §5): a failed build outranks one running, which outranks a PR still open. */
export const CI_RANK: Record<CiState, number> = { failure: 6, error: 6, pending: 5, open: 4, success: 3, 'no-ci': 2, closed: 1 };
export function worstPr(prs: LinePr[] | undefined): LinePr | null {
  return prs?.length ? prs.reduce((a, b) => (CI_RANK[b.ci] > CI_RANK[a.ci] ? b : a)) : null;
}

export const CI_VIEW: Record<CiState, { tag: string; tone: Tone; symbol: string }> = {
  open: { tag: 'PR ○', tone: 'idle', symbol: '○' },
  pending: { tag: 'MRG ●', tone: 'ask', symbol: '●' },
  success: { tag: 'MRG ✓', tone: 'done', symbol: '✓' },
  failure: { tag: 'MRG ✗', tone: 'error', symbol: '✗' },
  error: { tag: 'MRG ✗', tone: 'error', symbol: '✗' },
  'no-ci': { tag: 'MRG –', tone: 'idle', symbol: '–' },
  closed: { tag: 'PR', tone: 'idle', symbol: '' },
};

/** Build time: since → finishedAt once done, since → now while running. */
export function ciDuration(p: LinePr, now: number): string {
  return elapsed(p.since, p.finishedAt ? Date.parse(p.finishedAt) : now);
}
const wrap = (head: string, d: string) => (d ? `${head} (${d})` : head);

export function ciSublabel(p: LinePr, now: number): string {
  switch (p.ci) {
    case 'open': return t('line.ciWaitMerge');
    case 'pending': return wrap('CI', ciDuration(p, now));
    case 'success': return wrap('CI ✓', ciDuration(p, now));
    case 'failure': case 'error': return wrap('CI ✗', ciDuration(p, now));
    case 'no-ci': return 'merged';
    case 'closed': return t('line.ciClosed');
  }
}

/** Jenkins build number: the last all-digit path segment of the build URL. */
export function buildNo(url: string | null): string | null {
  if (!url) return null;
  const segs = url.split(/[?#]/)[0].split('/').filter(Boolean);
  return [...segs].reverse().find((s) => /^\d+$/.test(s)) ?? null;
}
