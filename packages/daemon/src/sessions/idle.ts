import type { AgentDTO, Interaction, SessionDTO } from '@af/shared';
import type { Repo } from '../store/repo.ts';
import type { SessionManager } from './manager.ts';

/** A subagent that handed back this recently may still wake main up (same rule as busySessions in scripts/stable-lib.mjs). */
export const HANDBACK_GRACE_MS = 120_000;
export const IDLE_MS = 3_600_000;
export const SWEEP_EVERY_MS = 300_000;

/**
 * Work still in flight for this session: a turn, a pending question/permission, or a background subagent
 * (running, or handed back within HANDBACK_GRACE_MS). Background Bash/Monitor tasks have no dedicated stream
 * signal we rely on; their completion events refresh `lastActivity` instead.
 */
export function isBusy(session: SessionDTO, agents: AgentDTO[], pending: Interaction[], now: number): boolean {
  if (session.state === 'new' || session.state === 'running' || session.state === 'waiting') return true;
  if (pending.some((i) => i.sessionId === session.id)) return true;
  return agents.some((a) => a.sessionId === session.id && a.ref !== 'main'
    && (a.status === 'running' || now - Date.parse(a.updatedAt) < HANDBACK_GRACE_MS));
}

interface Deps {
  sessions: SessionManager; repo: Repo;
  now?: () => number; idleMs?: number; everyMs?: number;
}

/** Stops the claude process of sessions idle for an hour (spec §1); the session stays and resumes on the next message. */
export class IdleSweeper {
  private timer: ReturnType<typeof setInterval> | null = null;
  private sweeping = false;

  constructor(private d: Deps) {}

  start(): void {
    this.stop();
    this.timer = setInterval(() => {
      if (this.sweeping) return;
      this.sweep().catch((err) => console.error('[idle] sweep failed', err));
    }, this.d.everyMs ?? SWEEP_EVERY_MS);
    this.timer.unref();
  }

  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }

  async sweep(): Promise<string[]> {
    this.sweeping = true;
    try {
      const now = (this.d.now ?? Date.now)();
      const idleMs = this.d.idleMs ?? IDLE_MS;
      // sessions.isBusy also covers a /clear or an account switch in flight.
      const due = this.d.repo.listSessions().filter((s) => {
        const last = this.d.sessions.lastActivity(s.id);
        return last !== null && s.state === 'idle' && now - last >= idleMs && !this.d.sessions.isBusy(s.id);
      }).map((s) => s.id);
      // All at once, right after the check: nothing can wake a session between the check and its stop.
      const res = await Promise.allSettled(due.map((id) => this.d.sessions.suspend(id)));
      const done = due.filter((id, i) => {
        const r = res[i]!;
        if (r.status === 'rejected') console.error('[idle] suspend failed', id, r.reason);
        return r.status === 'fulfilled';
      });
      if (done.length) console.log(`[idle] suspended ${done.length} session(s) idle ≥ ${Math.round(idleMs / 60_000)} min`);
      return done;
    } finally { this.sweeping = false; }
  }
}
