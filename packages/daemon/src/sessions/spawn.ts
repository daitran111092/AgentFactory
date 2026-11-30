import { isPermissionMode, type InteractionAnswer, type InteractionPayload, type ObservedPermissionMode, type PermissionMode, type SessionDTO, type SessionState, type SpawnBatchRow, type Vendor } from '@af/shared';
import type { Repo } from '../store/repo.ts';
import type { EventBus } from '../events/bus.ts';
import type { Broker } from '../interactions/broker.ts';
import { titleFrom, type SessionManager } from './manager.ts';
import { pickFamilyColor } from './family-color.ts';
import { AppError } from '../util/errors.ts';

export interface ChildInfo { id: string; title: string; projectId: string; projectName: string; state: SessionState; following: boolean }
export interface SpawnRequest { projectId: string; prompt: string; title?: string }
export interface SpawnBatchRequest { projectId: string; title: string; prompt: string; items?: string[]; vendor?: Vendor }
export interface SpawnBatchResult { created: { index: number; sessionId: string; title: string }[]; skipped: { index: number; reason: string }[] }

/** Modes a child inherits from its parent; anything else (plan, CLI-only modes) → default, so the child runs its prompt now. */
const INHERITED: readonly string[] = ['default', 'acceptEdits', 'auto'];
export const childMode = (parent: ObservedPermissionMode): PermissionMode => (INHERITED.includes(parent) ? parent as PermissionMode : 'default');

// An answer may come from the relay, which skips parseAnswer: only a non-empty string prompt and an app mode are honored.
const editedPrompt = (v: unknown, fallback: string): string => (typeof v === 'string' && v.trim() ? v : fallback);
const editedMode = (v: unknown, fallback: PermissionMode): PermissionMode => (isPermissionMode(v) ? v : fallback);

/** The main agent's last assistant text of a session ('' when it has none yet). */
export async function lastAssistantText(repo: Pick<Repo, 'lastAssistant'>, sessionId: string): Promise<string> {
  const e = repo.lastAssistant(sessionId, 'main');
  return e?.t === 'message.assistant' ? e.text : '';
}

/** Spawn (spec 2026-11-28 session-spawn): a session asks for a child session in a registered project; the user approves
 *  on a `spawn` card raised in the parent's view, whatever the parent's permission mode. */
export class SpawnService {
  constructor(private d: {
    repo: Repo; bus: EventBus; broker: Broker; sessions: Pick<SessionManager, 'create'>;
    /** Like PermissionService: the parent shows `waiting` while its spawn card is pending. */
    onWaiting: (sessionId: string, waiting: boolean) => void;
  }) {}

  projects(): { id: string; name: string; path: string }[] {
    return this.d.repo.listProjects().filter((p) => p.visible).map((p) => ({ id: p.id, name: p.name, path: p.root }));
  }

  /** Holds until the user answers; 403 on deny. `signal` aborting (caller gone) expires the card. */
  async spawn(parentId: string, req: SpawnRequest, signal?: AbortSignal): Promise<{ sessionId: string; title: string }> {
    const parent = this.d.repo.getSession(parentId);
    if (!parent) throw new AppError(404, 'Session not found');
    const project = this.d.repo.getProject(req.projectId);
    if (!project) throw new AppError(404, 'Project not found');
    if (!req.prompt.trim()) throw new AppError(400, 'prompt must be non-empty');
    const title = req.title?.trim() || titleFrom(req.prompt);
    const a = await this.ask(parent, { kind: 'spawn', projectId: project.id, projectName: project.name, title, prompt: req.prompt, permissionMode: childMode(parent.permissionMode) }, signal);
    if (a.kind !== 'spawn' || a.decision !== 'create') throw new AppError(403, 'denied');

    const cur = this.current(parentId);
    const child = this.createChild(cur, cur.familyColor ?? pickFamilyColor(this.d.repo.listSessions()), {
      projectId: project.id, title, prompt: editedPrompt(a.prompt, req.prompt), permissionMode: editedMode(a.permissionMode, childMode(cur.permissionMode)),
    });
    return { sessionId: child.id, title: child.title };
  }

  /** Split (spec 2026-11-28 session-split): one `spawn_batch` card for 2–10 children, validated as a whole before the card
   *  is raised (400). Holds until answered; deny or no row included → 403; expiry → 409. Rows are created in order; a row
   *  that fails to create is skipped with its reason and the others still run. */
  async spawnBatch(parentId: string, reqs: SpawnBatchRequest[], signal?: AbortSignal): Promise<SpawnBatchResult> {
    const parent = this.d.repo.getSession(parentId);
    if (!parent) throw new AppError(404, 'Session not found');
    if (reqs.length < 2 || reqs.length > 10) throw new AppError(400, 'sessions must have 2 to 10 rows');
    const mode = childMode(parent.permissionMode);
    const rows: SpawnBatchRow[] = reqs.map((r, i) => {
      if ((r.vendor ?? 'claude') === 'codex') throw new AppError(400, 'Codex sessions are not available yet');
      const project = this.d.repo.getProject(r.projectId);
      if (!project) throw new AppError(400, `sessions[${i}]: project not found`);
      if (!r.title.trim()) throw new AppError(400, `sessions[${i}]: title must be non-empty`);
      if (!r.prompt.trim()) throw new AppError(400, `sessions[${i}]: prompt must be non-empty`);
      return { projectId: project.id, projectName: project.name, title: r.title.trim(), prompt: r.prompt, items: r.items ?? [], vendor: 'claude', permissionMode: mode };
    });
    const a = await this.ask(parent, { kind: 'spawn_batch', rows }, signal);
    if (a.kind !== 'spawn_batch' || a.decision !== 'create') throw new AppError(403, 'denied');

    // The answer may come from the relay (no parseAnswer): only well-formed rows with an in-range integer index count.
    const edits = new Map<number, { include?: unknown; prompt?: unknown; permissionMode?: unknown }>();
    for (const e of Array.isArray(a.rows) ? a.rows : []) {
      if (e && typeof e === 'object' && Number.isInteger(e.index) && e.index >= 0 && e.index < rows.length) edits.set(e.index, e);
    }
    const included = rows.map((_, i) => edits.get(i)?.include !== false);
    if (!included.includes(true)) throw new AppError(403, 'denied');

    const cur = this.current(parentId);
    const familyColor = cur.familyColor ?? pickFamilyColor(this.d.repo.listSessions()); // once for the whole batch
    const out: SpawnBatchResult = { created: [], skipped: [] };
    rows.forEach((row, index) => {
      if (!included[index]) { out.skipped.push({ index, reason: 'excluded by the user' }); return; }
      const e = edits.get(index);
      try {
        const child = this.createChild(cur, familyColor, {
          projectId: row.projectId, title: row.title, prompt: editedPrompt(e?.prompt, row.prompt), permissionMode: editedMode(e?.permissionMode, childMode(cur.permissionMode)),
        });
        out.created.push({ index, sessionId: child.id, title: child.title });
      } catch (err) {
        out.skipped.push({ index, reason: err instanceof Error ? err.message : String(err) });
      }
    });
    return out;
  }

  /** Raises an approval card on the parent and holds until answered; the parent shows `waiting` meanwhile.
   *  `signal` aborting (caller gone) expires the card → 409. */
  private async ask(parent: SessionDTO, payload: InteractionPayload, signal?: AbortSignal): Promise<InteractionAnswer> {
    const { interaction, answer } = this.d.broker.request({ projectId: parent.projectId, sessionId: parent.id, agentRef: 'main', payload });
    const expire = () => this.d.broker.expire(interaction.id);
    if (signal?.aborted) expire(); else signal?.addEventListener('abort', expire, { once: true });
    this.d.onWaiting(parent.id, true);
    try {
      return await answer;
    } catch {
      throw new AppError(409, 'The spawn request expired before the user answered');
    } finally {
      signal?.removeEventListener('abort', expire);
      this.d.onWaiting(parent.id, false);
    }
  }

  /** Re-read: the parent may have changed (or been removed) while the card was pending. */
  private current(parentId: string): SessionDTO {
    const cur = this.d.repo.getSession(parentId);
    if (!cur) throw new AppError(404, 'Session not found');
    return cur;
  }

  /** Creates one child of `cur` like the spawn spec says (parent's account/effort/model, parentId, following, family color),
   *  then colors the parent if it is still uncolored — only once it really has a child (a failed create leaves it uncolored). */
  private createChild(cur: SessionDTO, familyColor: string, c: { projectId: string; title: string; prompt: string; permissionMode: PermissionMode }): SessionDTO {
    const child = this.d.sessions.create({
      projectId: c.projectId, prompt: { text: c.prompt }, title: c.title, permissionMode: c.permissionMode, effort: cur.effort, model: cur.model ?? null,
      vendor: cur.vendor, accountId: cur.accountId, accountPinned: cur.accountPinned, parentId: cur.id, following: true, familyColor,
    });
    if (!this.d.repo.getSession(cur.id)?.familyColor) {
      this.d.bus.publish({ t: 'session.updated', session: this.d.repo.updateSession(cur.id, { familyColor }, { touch: false }) });
    }
    return child;
  }

  children(parentId: string): ChildInfo[] {
    return this.d.repo.listSessions().filter((s) => s.parentId === parentId).map((s) => ({
      id: s.id, title: s.title, projectId: s.projectId, projectName: this.d.repo.getProject(s.projectId)?.name ?? '', state: s.state, following: s.following,
    }));
  }

  /** The child's state and full last answer; 403 unless `childId` is a child of `parentId`. */
  async childResult(parentId: string, childId: string): Promise<{ state: SessionState; lastError: string | null; text: string }> {
    const c = this.d.repo.getSession(childId);
    if (!c || c.parentId !== parentId) throw new AppError(403, 'Not a child of this session');
    return { state: c.state, lastError: c.lastError, text: await lastAssistantText(this.d.repo, c.id) };
  }
}
