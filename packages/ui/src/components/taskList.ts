import type { SessionLineDTO } from '@af/shared';

export type TaskBadge = 'QUEUE' | 'IMPLEMENT' | 'REVIEW' | 'FIX' | 'DONE';
export interface TaskRow { id: string; title: string; badge: TaskBadge; active: boolean; fixRounds: number; since: string | null }

const DONE_STATIONS = new Set(['done', 'assemble', 'final', 'finish', 'delivered']);

/** The session's task units in line order, each with the step it is in. */
export function taskRows(line: SessionLineDTO | undefined): TaskRow[] {
  if (!line) return [];
  return line.units.filter((u) => u.kind === 'task').map((u) => {
    const badge: TaskBadge = u.state === 'done' || DONE_STATIONS.has(u.station) ? 'DONE'
      : u.station === 'implement' ? 'IMPLEMENT' : u.station === 'review' ? 'REVIEW' : u.station === 'fix' ? 'FIX' : 'QUEUE';
    return { id: u.id, title: u.title, badge, active: u.state === 'active', fixRounds: u.fixRounds ?? 0, since: u.since };
  });
}

/** Rows the user closed (in `closed` and still DONE) vs the rest; both keep the line's creation order. A closed task the agent
 *  reopened (no longer DONE) is back in `open`. */
export function splitClosed(rows: TaskRow[], closed: ReadonlySet<string>): { open: TaskRow[]; closed: TaskRow[] } {
  const isClosed = (r: TaskRow) => r.badge === 'DONE' && closed.has(r.id);
  return { open: rows.filter((r) => !isClosed(r)), closed: rows.filter(isClosed) };
}

/** Compact elapsed time: "(<1m)", "(4m)", "(1h 05m)". */
export function fmtElapsed(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return '(<1m)';
  return m < 60 ? `(${m}m)` : `(${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m)`;
}
