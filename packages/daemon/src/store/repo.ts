import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { AppEvent, AppEventBody, HistoryEntry, Interaction, PinnedMessageDTO, ProjectDTO, SessionDTO } from '@af/shared';
import { sessionIdOf } from '@af/shared';
import type { Db } from './db.ts';
import { AppError } from '../util/errors.ts';

export type SessionPatch = Partial<Pick<SessionDTO, 'state' | 'claudeSessionId' | 'tokensIn' | 'tokensOut' | 'costUsd' | 'lastError' | 'title' | 'permissionMode' | 'effort' | 'favorite' | 'accountId' | 'needsReview'>>;
type Row = Record<string, any>;

const toProject = (r: Row): ProjectDTO => ({
  id: r.id, root: r.root, name: r.name, visible: !!r.visible, createdAt: r.created_at,
});
const toSession = (r: Row): SessionDTO => ({
  id: r.id, projectId: r.project_id, cwd: r.cwd, claudeSessionId: r.claude_session_id ?? null,
  runner: r.runner, state: r.state, title: r.title, tokensIn: r.tokens_in, tokensOut: r.tokens_out, costUsd: r.cost_usd,
  lastError: r.last_error ?? null, permissionMode: r.permission_mode ?? 'default', effort: r.effort ?? null,
  favorite: !!r.favorite,
  needsReview: !!r.needs_review,
  accountId: r.account_id ?? null,
  createdAt: r.created_at, updatedAt: r.updated_at,
});
const toInteraction = (r: Row): Interaction => ({
  id: r.id, kind: r.kind, projectId: r.project_id, sessionId: r.session_id ?? null,
  agentRef: r.agent_ref ?? null, payload: JSON.parse(r.payload_json), status: r.status,
  answer: r.answer_json ? JSON.parse(r.answer_json) : null, createdAt: r.created_at, answeredAt: r.answered_at ?? null,
});
const toHistory = (r: Row): HistoryEntry & { fileMtime: number } => ({
  claudeSessionId: r.claude_session_id, projectRoot: r.project_root, title: r.title, lastAt: r.last_at, turns: r.turns, file: r.file, fileMtime: r.file_mtime,
});
const toEvent = (r: Row): AppEvent => ({ ...JSON.parse(r.json), seq: r.seq, at: r.created_at });
const toPin = (r: Row): PinnedMessageDTO =>
  ({ sessionId: String(r.session_id), seq: Number(r.seq), role: r.role as PinnedMessageDTO['role'], text: String(r.text), pinnedAt: String(r.pinned_at) });

const SESSION_COLS: Record<keyof SessionPatch, string> = {
  state: 'state', claudeSessionId: 'claude_session_id', tokensIn: 'tokens_in', tokensOut: 'tokens_out',
  costUsd: 'cost_usd', lastError: 'last_error', title: 'title', permissionMode: 'permission_mode', effort: 'effort',
  favorite: 'favorite', accountId: 'account_id', needsReview: 'needs_review',
};

export class Repo {
  /** Live git branch per project (BranchTracker). In-memory only; absent until first read. */
  private branches = new Map<string, string | null>();

  constructor(private db: Db, private now = () => new Date().toISOString()) {}

  private toProject = (r: Row): ProjectDTO => {
    let p = toProject(r);
    if (this.branches.has(p.id)) p = { ...p, branch: this.branches.get(p.id) ?? null };
    return p;
  };
  setProjectBranch(id: string, branch: string | null): void { this.branches.set(id, branch); }

  upsertProject(root: string): ProjectDTO {
    const found = this.db.prepare('SELECT * FROM projects WHERE root = ?').get(root) as Row | undefined;
    if (found) return this.toProject(found);
    const p: ProjectDTO = { id: randomUUID(), root, name: basename(root) || root, visible: true, createdAt: this.now() };
    this.db.prepare('INSERT INTO projects (id, root, name, visible, created_at) VALUES (?, ?, ?, 1, ?)').run(p.id, p.root, p.name, p.createdAt);
    return this.getProject(p.id)!;
  }
  getProject(id: string): ProjectDTO | undefined {
    const r = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined;
    return r ? this.toProject(r) : undefined;
  }
  listProjects(): ProjectDTO[] {
    return (this.db.prepare('SELECT * FROM projects ORDER BY name').all() as Row[]).map(this.toProject);
  }

  insertSession(s: SessionDTO): void {
    this.db.prepare(`INSERT INTO sessions (id, project_id, cwd, claude_session_id, runner, state, title,
      tokens_in, tokens_out, cost_usd, last_error, permission_mode, effort, favorite, account_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(s.id, s.projectId, s.cwd, s.claudeSessionId, s.runner, s.state, s.title, s.tokensIn, s.tokensOut,
        s.costUsd, s.lastError, s.permissionMode, s.effort, s.favorite ? 1 : 0, s.accountId ?? null, s.createdAt, s.updatedAt);
  }
  getSession(id: string): SessionDTO | undefined {
    const r = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Row | undefined;
    return r ? toSession(r) : undefined;
  }
  listSessions(): SessionDTO[] {
    return (this.db.prepare('SELECT * FROM sessions ORDER BY updated_at DESC').all() as Row[]).map(toSession);
  }
  updateSession(id: string, patch: SessionPatch): SessionDTO {
    const keys = Object.keys(patch) as (keyof SessionPatch)[];
    const sets = keys.map((k) => `${SESSION_COLS[k]} = ?`);
    const vals = keys.map((k) => {
      const v = patch[k] as any;
      // node:sqlite refuses booleans — favorite / needsReview are stored as INTEGER 0/1.
      return typeof v === 'boolean' ? (v ? 1 : 0) : v;
    });
    const res = this.db.prepare(`UPDATE sessions SET ${[...sets, 'updated_at = ?'].join(', ')} WHERE id = ?`).run(...vals, this.now(), id);
    if (res.changes === 0) throw new AppError(404, `Session not found: ${id}`);
    return this.getSession(id)!;
  }

  /** Deletes a session and every event belonging to it. Returns whether the row existed. */
  deleteSession(id: string): boolean {
    this.db.prepare('DELETE FROM pinned_messages WHERE session_id = ?').run(id);
    this.db.prepare('DELETE FROM events WHERE session_id = ?').run(id);
    const res = this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    return res.changes > 0;
  }

  insertEvent(body: AppEventBody, at: string): number {
    const res = this.db.prepare('INSERT INTO events (session_id, type, json, created_at) VALUES (?, ?, ?, ?)')
      .run(sessionIdOf(body), body.t, JSON.stringify(body), at);
    return Number(res.lastInsertRowid);
  }
  eventsSince(seq: number, limit = 5000): AppEvent[] {
    return (this.db.prepare('SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?').all(seq, limit) as Row[]).map(toEvent);
  }
  eventsForSession(sessionId: string, opts: { excludeTypes?: string[] } = {}): AppEvent[] {
    const ex = opts.excludeTypes ?? [];
    const sql = `SELECT * FROM events WHERE session_id = ?${ex.length ? ` AND type NOT IN (${ex.map(() => '?').join(', ')})` : ''} ORDER BY seq`;
    return (this.db.prepare(sql).all(sessionId, ...ex) as Row[]).map(toEvent);
  }
  /** Only the given event types of one session, in order (e.g. the file viewer's roots read just the writes, not the whole transcript). */
  eventsOfTypes(sessionId: string, types: string[]): AppEvent[] {
    if (types.length === 0) return [];
    const sql = `SELECT * FROM events WHERE session_id = ? AND type IN (${types.map(() => '?').join(', ')}) ORDER BY seq`;
    return (this.db.prepare(sql).all(sessionId, ...types) as Row[]).map(toEvent);
  }
  getEvent(sessionId: string, seq: number): AppEvent | undefined {
    const r = this.db.prepare('SELECT * FROM events WHERE session_id = ? AND seq = ?').get(sessionId, seq) as Row | undefined;
    return r ? toEvent(r) : undefined;
  }
  /** Drops a session's superseded pins.updated rows (each carries the full pin list). */
  prunePinEvents(sessionId: string, keepSeq: number): void {
    this.db.prepare("DELETE FROM events WHERE session_id = ? AND type = 'pins.updated' AND seq < ?").run(sessionId, keepSeq);
  }
  lastSeq(): number {
    const r = this.db.prepare('SELECT MAX(seq) AS m FROM events').get() as Row;
    return Number(r.m ?? 0);
  }
  pruneEvents(beforeIso: string): number {
    return Number(this.db.prepare('DELETE FROM events WHERE created_at < ?').run(beforeIso).changes);
  }

  /** Pinned chat messages (newest first); pinning twice keeps the first pin. */
  pinMessage(sessionId: string, seq: number, role: PinnedMessageDTO['role'], text: string, at = this.now()): void {
    this.db.prepare('INSERT OR IGNORE INTO pinned_messages (session_id, seq, role, text, pinned_at) VALUES (?, ?, ?, ?, ?)')
      .run(sessionId, seq, role, text, at);
  }
  unpinMessage(sessionId: string, seq: number): boolean {
    return this.db.prepare('DELETE FROM pinned_messages WHERE session_id = ? AND seq = ?').run(sessionId, seq).changes > 0;
  }
  listPins(sessionId: string): PinnedMessageDTO[] {
    return (this.db.prepare('SELECT * FROM pinned_messages WHERE session_id = ? ORDER BY pinned_at DESC, seq DESC').all(sessionId) as Row[]).map(toPin);
  }
  listAllPins(): PinnedMessageDTO[] {
    return (this.db.prepare('SELECT * FROM pinned_messages ORDER BY pinned_at DESC, seq DESC').all() as Row[]).map(toPin);
  }

  insertInteraction(i: Interaction): void {
    this.db.prepare(`INSERT INTO interactions (id, kind, project_id, session_id, agent_ref, payload_json, status, answer_json, created_at, answered_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(i.id, i.kind, i.projectId, i.sessionId, i.agentRef,
      JSON.stringify(i.payload), i.status, i.answer ? JSON.stringify(i.answer) : null, i.createdAt, i.answeredAt);
  }
  updateInteraction(i: Interaction): void {
    this.db.prepare('UPDATE interactions SET status = ?, answer_json = ?, answered_at = ? WHERE id = ?')
      .run(i.status, i.answer ? JSON.stringify(i.answer) : null, i.answeredAt, i.id);
  }
  getInteraction(id: string): Interaction | undefined {
    const r = this.db.prepare('SELECT * FROM interactions WHERE id = ?').get(id) as Row | undefined;
    return r ? toInteraction(r) : undefined;
  }
  listInteractions(status?: Interaction['status']): Interaction[] {
    const rows = status
      ? this.db.prepare('SELECT * FROM interactions WHERE status = ? ORDER BY created_at').all(status)
      : this.db.prepare('SELECT * FROM interactions ORDER BY created_at').all();
    return (rows as Row[]).map(toInteraction);
  }

  upsertHistory(e: HistoryEntry, fileMtime: number): void {
    this.db.prepare(`INSERT INTO history_index (claude_session_id, project_root, title, last_at, turns, file, file_mtime)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(claude_session_id) DO UPDATE SET
      project_root = excluded.project_root, title = excluded.title, last_at = excluded.last_at, turns = excluded.turns,
      file = excluded.file, file_mtime = excluded.file_mtime`).run(e.claudeSessionId, e.projectRoot, e.title, e.lastAt, e.turns, e.file, fileMtime);
  }
  getHistoryByFile(file: string): (HistoryEntry & { fileMtime: number }) | undefined {
    const r = this.db.prepare('SELECT * FROM history_index WHERE file = ?').get(file) as Row | undefined;
    return r ? toHistory(r) : undefined;
  }
  getHistory(claudeSessionId: string): HistoryEntry | undefined {
    const r = this.db.prepare('SELECT * FROM history_index WHERE claude_session_id = ?').get(claudeSessionId) as Row | undefined;
    return r ? toHistory(r) : undefined;
  }
  listHistory(projectRoot?: string): HistoryEntry[] {
    const rows = projectRoot
      ? this.db.prepare('SELECT * FROM history_index WHERE project_root = ? ORDER BY last_at DESC').all(projectRoot)
      : this.db.prepare('SELECT * FROM history_index ORDER BY last_at DESC').all();
    return (rows as Row[]).map(toHistory);
  }

  // ─── M2 project CRUD helpers ────────────────────────────────────────────

  /**
   * registerProject: insert-or-return, accepting visible.
   * If the project already exists and visible differs from the supplied value,
   * the visible flag is updated via updateProject.
   * The original upsertProject(root) is preserved for M1 call sites.
   */
  registerProject(input: { root: string; name?: string; visible?: boolean }): ProjectDTO {
    const existing = this.getProjectByRoot(input.root);
    if (existing) {
      if (input.visible !== undefined && input.visible !== existing.visible) {
        return this.updateProject(existing.id, { visible: input.visible })!;
      }
      return existing;
    }
    const id = randomUUID();
    const name = input.name ?? (basename(input.root) || input.root);
    const visible = input.visible ?? true;
    const createdAt = this.now();
    this.db.prepare('INSERT INTO projects (id, root, name, visible, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, input.root, name, visible ? 1 : 0, createdAt);
    return this.getProject(id)!;
  }

  updateProject(id: string, patch: { visible?: boolean; name?: string }): ProjectDTO | undefined {
    const cur = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined;
    if (!cur) return undefined;
    const next = {
      visible: patch.visible ?? Boolean(cur.visible),
      name: patch.name ?? cur.name,
    };
    this.db.prepare('UPDATE projects SET visible = ?, name = ? WHERE id = ?')
      .run(next.visible ? 1 : 0, next.name, id);
    return this.getProject(id)!;
  }

  getProjectByRoot(root: string): ProjectDTO | undefined {
    const r = this.db.prepare('SELECT * FROM projects WHERE root = ?').get(root) as Row | undefined;
    return r ? this.toProject(r) : undefined;
  }

  listVisibleProjects(): ProjectDTO[] {
    return (this.db.prepare('SELECT * FROM projects WHERE visible = 1 ORDER BY created_at').all() as Row[]).map(this.toProject);
  }
}
