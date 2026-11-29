import type { SessionDTO } from '@af/shared';
import type { Repo } from '../store/repo.ts';
import type { EventBus } from '../events/bus.ts';

export const ARCHIVE_AFTER_MS = 86_400_000;
export const ARCHIVE_EVERY_MS = 300_000;

/** Milliseconds between `from` and `to` that fall on a weekday (local time): Saturday and Sunday don't count. */
export function businessMs(from: number, to: number): number {
  let total = 0;
  let t = from;
  while (t < to) {
    const d = new Date(t);
    const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
    const end = Math.min(next, to);
    const day = d.getDay();
    if (day !== 0 && day !== 6) total += end - t;
    t = end;
  }
  return total;
}

/** Auto-archive candidate: not yet archived, not ★, not busy, and a business day without activity. */
export function isArchiveDue(s: SessionDTO, busy: boolean, now: number, afterMs = ARCHIVE_AFTER_MS): boolean {
  if (s.archivedAt !== null || s.favorite || busy) return false;
  const last = Date.parse(s.updatedAt);
  return Number.isFinite(last) && businessMs(last, now) >= afterMs;
}

interface Deps {
  repo: Repo; bus: EventBus; isBusy(id: string): boolean;
  now?: () => number; afterMs?: number; everyMs?: number;
}

/** Moves sessions idle for a business day into their project's Archived section (spec 2026-11-28-session-groups). */
export class ArchiveSweeper {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private d: Deps) {}

  start(): void {
    this.stop();
    this.sweep();
    this.timer = setInterval(() => {
      try { this.sweep(); } catch (err) { console.error('[archive] sweep failed', err); }
    }, this.d.everyMs ?? ARCHIVE_EVERY_MS);
    this.timer.unref();
  }

  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }

  sweep(): string[] {
    const now = (this.d.now ?? Date.now)();
    const at = new Date(now).toISOString();
    const due = this.d.repo.listSessions().filter((s) => isArchiveDue(s, this.d.isBusy(s.id), now, this.d.afterMs));
    for (const s of due) {
      const session = this.d.repo.updateSession(s.id, { archivedAt: at }, { touch: false });
      this.d.bus.publish({ t: 'session.updated', session });
    }
    if (due.length) console.log(`[archive] archived ${due.length} session(s)`);
    return due.map((s) => s.id);
  }
}
