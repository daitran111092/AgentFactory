import type { AppEvent, SessionDTO } from '@af/shared';
import type { Repo } from '../store/repo.ts';
import type { EventBus } from '../events/bus.ts';
import { INTERRUPTED_BY_RESTART, type SessionManager } from './manager.ts';
import { lastAssistantText } from './spawn.ts';

export type NoticeKind = 'finished' | 'failed' | 'marked done' | 'interrupted';
/** Longest child answer quoted in a notice; the parent calls child_result for the rest. */
export const NOTICE_MAX_CHARS = 1500;
const TRUNCATED = '…truncated, call child_result for the full text';
/** While a settled child is still busy with no event due (a subagent's hand-back grace), look again this often. */
export const RECHECK_MS = 15_000;
/** An interrupted child's last answer is from an earlier turn: say so instead of quoting it. */
export const INTERRUPTED_NOTICE = "The child's turn was cut off by a daemon restart; its answer is lost.";

/** The system notice a parent receives about its child (spec session-spawn "Báo tin vào cha"). */
export function formatNotice(kind: NoticeKind, child: SessionDTO, projectName: string, text: string): string {
  const head = `[Agent Factory] Child session "${child.title}" (${projectName}, id ${child.id}) ${kind}.`;
  const body = text.length > NOTICE_MAX_CHARS ? text.slice(0, NOTICE_MAX_CHARS) + TRUNCATED : text;
  return body ? `${head}\n\n${body}` : head;
}

const midTurn = (state: SessionDTO['state']) => state === 'new' || state === 'running' || state === 'waiting';

/** The session an event may change the "settled" verdict of (state, pending interaction, background subagent). */
function sessionOf(e: AppEvent): string | null {
  switch (e.t) {
    case 'session.updated': return e.session.id;
    case 'interaction.resolved': return e.interaction.sessionId;
    case 'agent.spawned': case 'agent.finished': case 'turn.finished': return e.sessionId;
    default: return null;
  }
}

interface Deps {
  repo: Repo; bus: EventBus;
  sessions: Pick<SessionManager, 'isBusy' | 'send' | 'lastTurnEnd' | 'markInterruptReported'>;
  lastText?: (sessionId: string) => Promise<string>;
  recheckMs?: number;
}

/**
 * Wakes a parent session with a system notice when a followed child settles: failed (error state or an auth-failed
 * turn), finished (idle and not busy), marked done, or interrupted by a daemon restart. One notice per settle: the
 * settle is "consumed" (reported, even when nobody is told) until the child starts a new turn. Silent on a user
 * interrupt; a rate-limit auto-switch keeps the child busy (switching), so only the resumed turn reports.
 */
export class ChildNotifier {
  /** Children whose current settle is already consumed; cleared when they start a new turn. */
  private reported = new Set<string>();
  private queued = new Set<string>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private d: Deps) {}

  start(): () => void {
    const off = this.d.bus.subscribe((e) => {
      if (e.t === 'session.removed') { this.forget(e.sessionId); return; }
      const id = sessionOf(e);
      if (id) this.schedule(id);
    });
    return () => {
      off();
      for (const t of this.timers.values()) clearTimeout(t);
      this.timers.clear();
    };
  }

  /** After Mark Done (SessionManager.onMarkedDone): reported even when this settle already said "finished". */
  async notifyDone(childId: string): Promise<void> {
    const c = this.d.repo.getSession(childId);
    if (!c?.parentId) return;
    this.reported.add(c.id);
    await this.deliver(c, 'marked done', null);
  }

  /** At daemon start: children the previous daemon cut off mid-turn (SessionManager.boot/shutdown). Once told, the
   *  child's lastError becomes INTERRUPTED_BY_RESTART_REPORTED, so later restarts skip it. */
  notifyInterruptedAtStartup(): void {
    for (const c of this.d.repo.listSessions()) {
      if (!c.parentId || c.state !== 'suspended' || c.lastError !== INTERRUPTED_BY_RESTART || this.reported.has(c.id)) continue;
      this.report(c, 'interrupted', INTERRUPTED_NOTICE);
    }
  }

  /** Coalesces the burst of events one manager step publishes, and runs after that step is over (e.g. handleLimit
   *  has marked the session as switching by then). */
  private schedule(id: string): void {
    if (this.queued.has(id)) return;
    this.queued.add(id);
    queueMicrotask(() => { this.queued.delete(id); this.safeCheck(id); });
  }

  /** Runs outside any caller's try (microtask/timer): a throw here must never become an uncaught exception. */
  private safeCheck(id: string): void {
    try { this.check(id); } catch (err) { console.error('[child-notifier] check failed', id, err); }
  }

  private forget(id: string): void {
    this.reported.delete(id);
    this.clearTimer(id);
  }

  private check(id: string): void {
    const c = this.d.repo.getSession(id);
    if (!c?.parentId) return;
    if (midTurn(c.state)) { this.clearTimer(id); this.reported.delete(id); return; }
    if (this.reported.has(id)) return;
    // A rate-limit exit is 'error' while handleLimit switches (busy): wait — the relaunch, or its fail(), decides.
    if (c.state === 'error') return this.d.sessions.isBusy(id) ? this.recheckLater(id) : this.report(c, 'failed', c.lastError);
    if (c.state !== 'idle') { this.clearTimer(id); return; }
    if (this.d.sessions.isBusy(id)) return this.recheckLater(id);
    const end = this.d.sessions.lastTurnEnd(id);
    if (end === 'interrupted') { this.reported.add(id); return; } // the user stopped it: they are handling it
    const failed = end === 'auth' || end === 'error';
    this.report(c, failed ? 'failed' : 'finished', failed ? c.lastError : null);
  }

  /** Busy with nothing left to publish an event when that ends (a subagent's hand-back grace): poll. */
  private recheckLater(id: string): void {
    this.clearTimer(id);
    const t = setTimeout(() => { this.timers.delete(id); this.safeCheck(id); }, this.d.recheckMs ?? RECHECK_MS);
    t.unref?.();
    this.timers.set(id, t);
  }

  private clearTimer(id: string): void {
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    this.timers.delete(id);
  }

  private report(c: SessionDTO, kind: NoticeKind, text: string | null): void {
    this.reported.add(c.id);
    void this.deliver(c, kind, text);
  }

  /** `text` null/empty → the child's last answer. Dropped unless the child is followed by a live (not done) parent. */
  private async deliver(c: SessionDTO, kind: NoticeKind, text: string | null): Promise<void> {
    try {
      const parent = c.parentId ? this.d.repo.getSession(c.parentId) : null;
      if (!c.following || !parent || parent.state === 'done') return;
      const body = text || await (this.d.lastText ?? ((id) => lastAssistantText(this.d.repo, id)))(c.id);
      const project = this.d.repo.getProject(c.projectId)?.name ?? c.cwd;
      await this.d.sessions.send(parent.id, { text: formatNotice(kind, c, project, body) });
      if (kind === 'interrupted') this.d.sessions.markInterruptReported(c.id);
    } catch (err) {
      console.error('[child-notifier] could not notify the parent of', c.id, err);
    }
  }
}
