import { applyAgentEvent, type AgentDTO, type AgentMap, type AppEvent } from '@af/shared';
import type { Repo } from '../store/repo.ts';
import type { EventBus } from '../events/bus.ts';

/** Sessions touched within this window are replayed from their events on boot (M1 has no 'closed' state). */
export const REBUILD_WINDOW_MS = 7 * 86_400_000;

interface Deps { repo: Repo; bus: EventBus; now?: () => number }

/** In-memory projection of every session's agents (spec M3 §2.1). No DB table, no new events. */
export class AgentTracker {
  private agents: AgentMap = {};
  private off: (() => void) | null = null;

  constructor(private d: Deps) {}

  rebuild(): void {
    const now = (this.d.now ?? Date.now)();
    let m: AgentMap = {};
    for (const s of this.d.repo.listSessions()) {
      if (now - Date.parse(s.updatedAt) <= REBUILD_WINDOW_MS) {
        for (const e of this.d.repo.eventsForSession(s.id)) m = applyAgentEvent(m, e);
      }
      // The DB row is the truth for the main agent (SessionManager.boot() may just have suspended it);
      // replaying it last also finishes subagents that the log left "running".
      const synthetic: AppEvent = { t: 'session.updated', session: s, seq: 0, at: s.updatedAt };
      m = applyAgentEvent(m, synthetic);
    }
    this.agents = m;
  }

  /** Rebuild, then follow the bus. Call after SessionManager.boot() and before the server listens. */
  start(): void {
    this.rebuild();
    this.off?.();
    this.off = this.d.bus.subscribe((e) => { this.agents = applyAgentEvent(this.agents, e); });
  }

  stop(): void { this.off?.(); this.off = null; }

  list(): AgentDTO[] { return Object.values(this.agents); }
}
