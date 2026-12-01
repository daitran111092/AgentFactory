import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { isVendor, type AppEvent, type AppEventBody, type ClosedTaskDTO, type HistoryEntry, type Interaction, type PinnedMessageDTO, type ProjectDTO, type SessionDTO, type SessionGroupDTO, type Slice, type SessionLineDTO } from '@af/shared';
import { sessionIdOf } from '@af/shared';
import type { Db } from './db.ts';
import { AppError } from '../util/errors.ts';
import type { ProjectMeta } from '../adapters/types.ts';
import type { BacklogSection } from '../workflow/line-sources.ts';
import type { KnownUnit } from '../workflow/work-units.ts';

export type SessionPatch = Partial<Pick<SessionDTO, 'state' | 'claudeSessionId' | 'tokensIn' | 'tokensOut' | 'costUsd' | 'lastError' | 'title' | 'permissionMode' | 'effort' | 'model' | 'favorite' | 'accountId' | 'needsReview' | 'inReview' | 'accountPinned' | 'ctxUsed' | 'ctxWindow' | 'ctxCached' | 'groupId' | 'archivedAt' | 'parentId' | 'following' | 'familyColor'>>;
export interface ZoneAlias { rawKey: string; zoneKey: string; label: string | null }
type Row = Record<string, any>;

const toProject = (r: Row): ProjectDTO => ({
  id: r.id, root: r.root, name: r.name, aidlc: r.aidlc, visible: !!r.visible, createdAt: r.created_at,
  hubName: r.hub_name ?? null, hubIconVersion: r.hub_icon_version ?? null, hubIdHint: r.hub_id_hint ?? null,
  hubPrompted: !!r.hub_prompted, operatingModel: r.operating_model ?? null,
  inactiveAt: r.inactive_at ?? null, accountId: r.account_id ?? null,
});
const toSession = (r: Row): SessionDTO => ({
  id: r.id, projectId: r.project_id, sliceId: r.slice_id ?? null, cwd: r.cwd, claudeSessionId: r.claude_session_id ?? null,
  runner: r.runner, state: r.state, title: r.title, tokensIn: r.tokens_in, tokensOut: r.tokens_out, costUsd: r.cost_usd,
  lastError: r.last_error ?? null, permissionMode: r.permission_mode ?? 'default', effort: r.effort ?? null, model: r.model ?? null,
  favorite: !!r.favorite,
  needsReview: !!r.needs_review,
  inReview: !!r.in_review,
  vendor: isVendor(r.vendor) ? r.vendor : 'claude',
  accountId: r.account_id ?? null,
  accountPinned: !!r.account_pinned,
  ctxUsed: r.ctx_used ?? null, ctxWindow: r.ctx_window ?? null, ctxCached: r.ctx_cached ?? null,
  groupId: r.group_id ?? null, archivedAt: r.archived_at ?? null,
  parentId: r.parent_id ?? null, following: !!r.following, familyColor: r.family_color ?? null,
  createdAt: r.created_at, updatedAt: r.updated_at,
});
const toGroup = (r: Row): SessionGroupDTO => ({ id: r.id, projectId: r.project_id, name: r.name, createdAt: r.created_at });
const toInteraction = (r: Row): Interaction => ({
  id: r.id, kind: r.kind, projectId: r.project_id, sliceId: r.slice_id ?? null, sessionId: r.session_id ?? null,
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
  costUsd: 'cost_usd', lastError: 'last_error', title: 'title', permissionMode: 'permission_mode', effort: 'effort', model: 'model',
  favorite: 'favorite', accountId: 'account_id', needsReview: 'needs_review', inReview: 'in_review',
  accountPinned: 'account_pinned', ctxUsed: 'ctx_used', ctxWindow: 'ctx_window', ctxCached: 'ctx_cached',
  groupId: 'group_id', archivedAt: 'archived_at',
  parentId: 'parent_id', following: 'following', familyColor: 'family_color',
};

export class Repo {
  /** Live git branch per project (BranchTracker). In-memory only; absent until first read. */
  private branches = new Map<string, string | null>();
  /** Live Hub membership per project (MemberTracker). In-memory only; absent until first set. */
  private members = new Map<string, { hubId: string; mount: string } | null>();

  constructor(private db: Db, private now = () => new Date().toISOString()) {}

  private toProject = (r: Row): ProjectDTO => {
    let p = toProject(r);
    if (this.branches.has(p.id)) p = { ...p, branch: this.branches.get(p.id) ?? null };
    if (this.members.has(p.id)) p = { ...p, memberOf: this.members.get(p.id) ?? null };
    return p;
  };
  setProjectBranch(id: string, branch: string | null): void { this.branches.set(id, branch); }
  setProjectMember(id: string, m: { hubId: string; mount: string } | null): void { this.members.set(id, m); }

  upsertProject(root: string): ProjectDTO {
    const found = this.db.prepare('SELECT * FROM projects WHERE root = ?').get(root) as Row | undefined;
    if (found) return this.toProject(found);
    const p: ProjectDTO = { id: randomUUID(), root, name: basename(root) || root, aidlc: 'none', visible: true, createdAt: this.now() };
    this.db.prepare('INSERT INTO projects (id, root, name, aidlc, visible, created_at) VALUES (?, ?, ?, ?, 1, ?)').run(p.id, p.root, p.name, p.aidlc, p.createdAt);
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
    this.db.prepare(`INSERT INTO sessions (id, project_id, slice_id, cwd, claude_session_id, runner, state, title,
      tokens_in, tokens_out, cost_usd, last_error, permission_mode, effort, model, favorite, vendor, account_id,
      account_pinned, ctx_used, ctx_window, group_id, archived_at, parent_id, following, family_color, in_review, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(s.id, s.projectId, s.sliceId, s.cwd, s.claudeSessionId, s.runner, s.state, s.title, s.tokensIn, s.tokensOut,
        s.costUsd, s.lastError, s.permissionMode, s.effort, s.model ?? null, s.favorite ? 1 : 0, s.vendor, s.accountId ?? null,
        s.accountPinned ? 1 : 0, s.ctxUsed ?? null, s.ctxWindow ?? null, s.groupId ?? null, s.archivedAt ?? null, s.parentId ?? null, s.following ? 1 : 0, s.familyColor ?? null, s.inReview ? 1 : 0, s.createdAt, s.updatedAt);
  }
  getSession(id: string): SessionDTO | undefined {
    const r = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Row | undefined;
    return r ? toSession(r) : undefined;
  }
  listSessions(): SessionDTO[] {
    return (this.db.prepare('SELECT * FROM sessions ORDER BY updated_at DESC').all() as Row[]).map(toSession);
  }
  /** `touch: false` keeps updated_at: housekeeping (idle suspend, account pin, context meter) is not activity and
   *  must not reorder the sidebar or reset its archive clock. Unarchiving is explicit (archivedAt: null), never a side effect. */
  updateSession(id: string, patch: SessionPatch, { touch = true }: { touch?: boolean } = {}): SessionDTO {
    const keys = Object.keys(patch) as (keyof SessionPatch)[];
    const sets = keys.map((k) => `${SESSION_COLS[k]} = ?`);
    const vals = keys.map((k) => {
      const v = patch[k] as any;
      // node:sqlite refuses booleans — favorite / needsReview are stored as INTEGER 0/1.
      return typeof v === 'boolean' ? (v ? 1 : 0) : v;
    });
    if (touch) { sets.push('updated_at = ?'); vals.push(this.now()); }
    const res = this.db.prepare(`UPDATE sessions SET ${sets.length ? sets.join(', ') : 'id = id'} WHERE id = ?`).run(...vals, id);
    if (res.changes === 0) throw new AppError(404, `Session not found: ${id}`);
    return this.getSession(id)!;
  }

  getAppSetting(key: string): string | undefined {
    return (this.db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
  }
  setAppSetting(key: string, value: string): void {
    this.db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }
  listGroups(projectId?: string): SessionGroupDTO[] {
    const rows = projectId === undefined
      ? this.db.prepare('SELECT * FROM session_groups ORDER BY name COLLATE NOCASE').all()
      : this.db.prepare('SELECT * FROM session_groups WHERE project_id = ? ORDER BY name COLLATE NOCASE').all(projectId);
    return (rows as Row[]).map(toGroup);
  }
  getGroup(id: string): SessionGroupDTO | undefined {
    const r = this.db.prepare('SELECT * FROM session_groups WHERE id = ?').get(id) as Row | undefined;
    return r ? toGroup(r) : undefined;
  }
  insertGroup(projectId: string, name: string): SessionGroupDTO {
    const g: SessionGroupDTO = { id: randomUUID(), projectId, name, createdAt: this.now() };
    this.db.prepare('INSERT INTO session_groups (id, project_id, name, created_at) VALUES (?, ?, ?, ?)').run(g.id, g.projectId, g.name, g.createdAt);
    return g;
  }
  renameGroup(id: string, name: string): SessionGroupDTO {
    const res = this.db.prepare('UPDATE session_groups SET name = ? WHERE id = ?').run(name, id);
    if (res.changes === 0) throw new AppError(404, `Group not found: ${id}`);
    return this.getGroup(id)!;
  }
  /** Drops the group; its sessions go back to the project root. Returns the ids of the sessions that moved. */
  deleteGroup(id: string): string[] {
    const moved = (this.db.prepare('SELECT id FROM sessions WHERE group_id = ?').all(id) as Row[]).map((r) => String(r.id));
    this.db.prepare('UPDATE sessions SET group_id = NULL WHERE group_id = ?').run(id);
    const res = this.db.prepare('DELETE FROM session_groups WHERE id = ?').run(id);
    if (res.changes === 0) throw new AppError(404, `Group not found: ${id}`);
    return moved;
  }

  /** Deletes a session and every event belonging to it. Returns whether the row existed. */
  deleteSession(id: string): boolean {
    this.db.prepare('DELETE FROM session_lines WHERE session_id = ?').run(id);
    this.db.prepare('DELETE FROM confirmed_units WHERE session_id = ?').run(id);
    this.db.prepare('DELETE FROM pinned_messages WHERE session_id = ?').run(id);
    this.db.prepare('DELETE FROM closed_tasks WHERE session_id = ?').run(id);
    this.db.prepare('DELETE FROM pr_calls WHERE session_id = ?').run(id);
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
  /** One page of the session's user/assistant messages, newest page first (phone history paging): rows before
   *  `beforeSeq` (all when absent), at most `limit`, returned oldest→newest; `hasMore` = older rows exist. */
  messagesForSession(sessionId: string, opts: { beforeSeq?: number; limit: number }): { events: AppEvent[]; hasMore: boolean } {
    const before = opts.beforeSeq !== undefined;
    const sql = `SELECT * FROM events WHERE session_id = ? AND type IN ('message.user', 'message.assistant')${before ? ' AND seq < ?' : ''} ORDER BY seq DESC LIMIT ?`;
    const rows = this.db.prepare(sql).all(sessionId, ...(before ? [opts.beforeSeq as number] : []), opts.limit + 1) as Row[];
    const hasMore = rows.length > opts.limit;
    return { events: rows.slice(0, opts.limit).reverse().map(toEvent), hasMore };
  }
  /** Only the given event types of one session, in order (e.g. the file viewer's roots read just the writes, not the whole transcript). */
  eventsOfTypes(sessionId: string, types: string[]): AppEvent[] {
    if (types.length === 0) return [];
    const sql = `SELECT * FROM events WHERE session_id = ? AND type IN (${types.map(() => '?').join(', ')}) ORDER BY seq`;
    return (this.db.prepare(sql).all(sessionId, ...types) as Row[]).map(toEvent);
  }
  /** The session's reported-line events (spec reported-line §3), in order. */
  reportsForSession(sessionId: string): AppEvent[] {
    return (this.db.prepare("SELECT * FROM events WHERE session_id = ? AND type = 'line.reported' ORDER BY seq").all(sessionId) as Row[]).map(toEvent);
  }
  /** The session's last `message.assistant` of one agent (the line reads main's to tell when it waits for your approval). */
  lastAssistant(sessionId: string, agentRef = 'main'): AppEvent | undefined {
    const r = this.db.prepare("SELECT * FROM events WHERE session_id = ? AND type = 'message.assistant' AND json_extract(json, '$.agentRef') = ? ORDER BY seq DESC LIMIT 1")
      .get(sessionId, agentRef) as Row | undefined;
    return r ? toEvent(r) : undefined;
  }
  getEvent(sessionId: string, seq: number): AppEvent | undefined {
    const r = this.db.prepare('SELECT * FROM events WHERE session_id = ? AND seq = ?').get(sessionId, seq) as Row | undefined;
    return r ? toEvent(r) : undefined;
  }
  /** The `tool.result` of one tool use (ci-tracker reads the PR URL `gh pr create` printed). */
  toolResult(sessionId: string, toolUseId: string): { ok: boolean; summary: string } | undefined {
    const r = this.db.prepare("SELECT json FROM events WHERE session_id = ? AND type = 'tool.result' AND json_extract(json, '$.toolUseId') = ? ORDER BY seq DESC LIMIT 1")
      .get(sessionId, toolUseId) as { json: string } | undefined;
    if (!r) return undefined;
    const e = JSON.parse(r.json) as { ok: boolean; summary: string };
    return { ok: e.ok, summary: e.summary };
  }
  /** Drops a session's superseded line.updated rows (each carries the full DTO). */
  pruneLineEvents(sessionId: string, keepSeq: number): void {
    this.db.prepare("DELETE FROM events WHERE session_id = ? AND type = 'line.updated' AND seq < ?").run(sessionId, keepSeq);
  }
  /** Drops a session's superseded pins.updated rows (each carries the full pin list). */
  prunePinEvents(sessionId: string, keepSeq: number): void {
    this.db.prepare("DELETE FROM events WHERE session_id = ? AND type = 'pins.updated' AND seq < ?").run(sessionId, keepSeq);
  }
  /** Drops a session's superseded session.commands rows (each carries the full slash command list). */
  pruneCommandsEvents(sessionId: string, keepSeq: number): void {
    this.db.prepare("DELETE FROM events WHERE session_id = ? AND type = 'session.commands' AND seq < ?").run(sessionId, keepSeq);
  }
  /** Drops a session's superseded session.env rows (only the latest env matters). */
  pruneEnvEvents(sessionId: string, keepSeq: number): void {
    this.db.prepare("DELETE FROM events WHERE session_id = ? AND type = 'session.env' AND seq < ?").run(sessionId, keepSeq);
  }
  /** Drops a session's superseded closed-tasks.updated rows (each carries the full id list). */
  pruneClosedTaskEvents(sessionId: string, keepSeq: number): void {
    this.db.prepare("DELETE FROM events WHERE session_id = ? AND type = 'closed-tasks.updated' AND seq < ?").run(sessionId, keepSeq);
  }
  lastSeq(): number {
    const r = this.db.prepare('SELECT MAX(seq) AS m FROM events').get() as Row;
    return Number(r.m ?? 0);
  }
  /** Age-based prune; line.reported rows stay (works are numbered by report order, spec reported-line). */
  pruneEvents(beforeIso: string): number {
    return Number(this.db.prepare("DELETE FROM events WHERE created_at < ? AND type != 'line.reported'").run(beforeIso).changes);
  }

  upsertLine(l: SessionLineDTO): void {
    this.db.prepare(`INSERT INTO session_lines (session_id, dto_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET dto_json = excluded.dto_json, updated_at = excluded.updated_at`)
      .run(l.sessionId, JSON.stringify(l), l.updatedAt);
  }
  listLines(): SessionLineDTO[] {
    const out: SessionLineDTO[] = [];
    for (const r of this.db.prepare('SELECT dto_json FROM session_lines').all() as Row[]) {
      try { out.push(JSON.parse(r.dto_json)); } catch { /* a corrupt row must not break boot */ }
    }
    return out;
  }
  deleteLine(sessionId: string): void {
    this.db.prepare('DELETE FROM session_lines WHERE session_id = ?').run(sessionId);
  }
  /** A delivered rocket the user confirmed (Session Line); idempotent. */
  confirmUnit(sessionId: string, unitId: string): void {
    this.db.prepare('INSERT OR IGNORE INTO confirmed_units (session_id, unit_id, at) VALUES (?, ?, ?)').run(sessionId, unitId, this.now());
  }
  listConfirmed(sessionId: string): string[] {
    return (this.db.prepare('SELECT unit_id FROM confirmed_units WHERE session_id = ?').all(sessionId) as Row[]).map((r) => String(r.unit_id));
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
  /** Tasks the user closed (Tasks tab → Closed group); closing twice keeps the first close. */
  closeTasks(sessionId: string, unitIds: string[], at = this.now()): void {
    const ins = this.db.prepare('INSERT OR IGNORE INTO closed_tasks (session_id, unit_id, closed_at) VALUES (?, ?, ?)');
    for (const u of unitIds) ins.run(sessionId, u, at);
  }
  reopenTask(sessionId: string, unitId: string): boolean {
    return this.db.prepare('DELETE FROM closed_tasks WHERE session_id = ? AND unit_id = ?').run(sessionId, unitId).changes > 0;
  }
  listClosedTasks(sessionId: string): string[] {
    return (this.db.prepare('SELECT unit_id FROM closed_tasks WHERE session_id = ? ORDER BY closed_at, unit_id').all(sessionId) as Row[]).map((r) => String(r.unit_id));
  }
  listAllClosedTasks(): ClosedTaskDTO[] {
    return (this.db.prepare('SELECT * FROM closed_tasks ORDER BY session_id, closed_at, unit_id').all() as Row[])
      .map((r) => ({ sessionId: String(r.session_id), unitId: String(r.unit_id), closedAt: String(r.closed_at) }));
  }
  listAllPins(): PinnedMessageDTO[] {
    return (this.db.prepare('SELECT * FROM pinned_messages ORDER BY pinned_at DESC, seq DESC').all() as Row[]).map(toPin);
  }

  /** Work units of backlog files (spec work-units §2.2): insert or refresh text/section/path and last_seen; first_seen stays. */
  upsertWorkUnits(root: string, units: { id: string; path: string; text: string; section: BacklogSection }[]): void {
    const at = this.now();
    const st = this.db.prepare(`INSERT INTO work_units (id, project_root, path, last_text, section, first_seen, last_seen)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET project_root = excluded.project_root, path = excluded.path,
      last_text = excluded.last_text, section = excluded.section, last_seen = excluded.last_seen`);
    for (const u of units) st.run(u.id, root, u.path, u.text, u.section, at, at);
  }
  /**
   * `firstSeen`: when the tracker first read the item (the item may be older than its row); `lastSeen`: the last time it
   * read the file with the item in it — or, for an item that left, the read that found it gone (`touchWorkUnits`).
   */
  listWorkUnits(path: string): (KnownUnit & { firstSeen: string; lastSeen: string })[] {
    return (this.db.prepare('SELECT id, last_text, section, first_seen, last_seen FROM work_units WHERE path = ? ORDER BY first_seen, id').all(path) as Row[])
      .map((r) => ({ id: String(r.id), text: String(r.last_text), section: r.section as BacklogSection, firstSeen: String(r.first_seen), lastSeen: String(r.last_seen) }));
  }
  /** These units were in their file until now: last_seen moves to now, nothing else changes. */
  touchWorkUnits(ids: string[]): void {
    const at = this.now();
    const st = this.db.prepare('UPDATE work_units SET last_seen = ? WHERE id = ?');
    for (const id of ids) st.run(at, id);
  }
  hasWorkUnit(id: string): boolean {
    return this.db.prepare('SELECT 1 FROM work_units WHERE id = ?').get(id) !== undefined;
  }

  insertInteraction(i: Interaction): void {
    this.db.prepare(`INSERT INTO interactions (id, kind, project_id, slice_id, session_id, agent_ref, payload_json, status, answer_json, created_at, answered_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(i.id, i.kind, i.projectId, i.sliceId, i.sessionId, i.agentRef,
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
   * registerProject: insert-or-return, accepting aidlc and visible.
   * If the project already exists and visible differs from the supplied value,
   * the visible flag is updated via updateProject.
   * The original upsertProject(root) is preserved for M1 call sites.
   */
  registerProject(input: { root: string; name?: string; aidlc: 'v0.8' | 'v1' | 'none'; visible?: boolean }): ProjectDTO {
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
    this.db.prepare('INSERT INTO projects (id, root, name, aidlc, visible, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, input.root, name, input.aidlc, visible ? 1 : 0, createdAt);
    return this.getProject(id)!;
  }

  updateProject(id: string, patch: { visible?: boolean; name?: string; aidlc?: 'v0.8' | 'v1' | 'none' }): ProjectDTO | undefined {
    const cur = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined;
    if (!cur) return undefined;
    const next = {
      visible: patch.visible ?? Boolean(cur.visible),
      name: patch.name ?? cur.name,
      aidlc: (patch.aidlc ?? cur.aidlc) as 'v0.8' | 'v1' | 'none',
    };
    this.db.prepare('UPDATE projects SET visible = ?, name = ?, aidlc = ? WHERE id = ?')
      .run(next.visible ? 1 : 0, next.name, next.aidlc, id);
    return this.getProject(id)!;
  }

  /** Sidebar "Không hoạt động": stamps now (true) or clears it (false). Activity after the stamp brings the project back. */
  setProjectInactive(id: string, inactive: boolean): ProjectDTO | undefined {
    const res = this.db.prepare('UPDATE projects SET inactive_at = ? WHERE id = ?').run(inactive ? this.now() : null, id);
    return res.changes ? this.getProject(id) : undefined;
  }

  /** Default account of the project's sessions; null = follow the global active account. */
  setProjectAccount(id: string, accountId: string | null): ProjectDTO | undefined {
    const res = this.db.prepare('UPDATE projects SET account_id = ? WHERE id = ?').run(accountId, id);
    return res.changes ? this.getProject(id) : undefined;
  }

  getProjectByRoot(root: string): ProjectDTO | undefined {
    const r = this.db.prepare('SELECT * FROM projects WHERE root = ?').get(root) as Row | undefined;
    return r ? this.toProject(r) : undefined;
  }

  listVisibleProjects(): ProjectDTO[] {
    return (this.db.prepare('SELECT * FROM projects WHERE visible = 1 ORDER BY created_at').all() as Row[]).map(this.toProject);
  }

  // ─── M2 slices_cache helpers ─────────────────────────────────────────────

  /**
   * Replace all slices for a project in a single transaction.
   * The existing slices_cache table uses column "slice_id" for the localId.
   */
  upsertSlices(projectId: string, slices: Slice[], sourceMtime: Record<string, number>): void {
    const now = this.now();
    const ins = this.db.prepare(
      'INSERT INTO slices_cache (project_id, slice_id, json, source_mtime, parsed_at) VALUES (?, ?, ?, ?, ?)',
    );
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM slices_cache WHERE project_id = ?').run(projectId);
      for (const sl of slices) {
        ins.run(projectId, sl.localId, JSON.stringify(sl), sourceMtime[sl.source] ?? 0, now);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getSlicesByProject(projectId: string): Slice[] {
    return (this.db.prepare('SELECT json FROM slices_cache WHERE project_id = ? ORDER BY slice_id').all(projectId) as Row[])
      .map((r) => JSON.parse(r.json) as Slice);
  }

  /**
   * sliceId = `${projectId}:${localId}` — split on FIRST colon only.
   * UUID project IDs contain no colon; localId may contain colons.
   */
  getSliceById(sliceId: string): Slice | undefined {
    const idx = sliceId.indexOf(':');
    if (idx < 0) return undefined;
    const projectId = sliceId.slice(0, idx);
    const localId = sliceId.slice(idx + 1);
    const r = this.db.prepare('SELECT json FROM slices_cache WHERE project_id = ? AND slice_id = ?').get(projectId, localId) as Row | undefined;
    return r ? (JSON.parse(r.json) as Slice) : undefined;
  }

  deleteSlicesForProject(projectId: string): void {
    this.db.prepare('DELETE FROM slices_cache WHERE project_id = ?').run(projectId);
  }

  getAllSlices(): Slice[] {
    return (this.db.prepare('SELECT json FROM slices_cache ORDER BY project_id, slice_id').all() as Row[])
      .map((r) => JSON.parse(r.json) as Slice);
  }

  // ─── M3 Hub + zone aliases ──────────────────────────────────────────────

  getHubIconFile(id: string): string | null {
    const r = this.db.prepare('SELECT hub_icon FROM projects WHERE id = ?').get(id) as Row | undefined;
    return r?.hub_icon ?? null;
  }

  updateProjectHub(id: string, patch: { hubName?: string | null; hubPrompted?: boolean; hubIcon?: { file: string; version: string } | null }): ProjectDTO | undefined {
    if (!this.getProject(id)) return undefined;
    const sets: string[] = [];
    const vals: (string | number | null)[] = [];
    if (patch.hubName !== undefined) { sets.push('hub_name = ?'); vals.push(patch.hubName); }
    if (patch.hubPrompted !== undefined) { sets.push('hub_prompted = ?'); vals.push(patch.hubPrompted ? 1 : 0); }
    if (patch.hubIcon !== undefined) {
      sets.push('hub_icon = ?', 'hub_icon_version = ?');
      vals.push(patch.hubIcon?.file ?? null, patch.hubIcon?.version ?? null);
    }
    if (sets.length) this.db.prepare(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
    return this.getProject(id);
  }

  setProjectMeta(id: string, meta: ProjectMeta): { project: ProjectDTO; changed: boolean } | undefined {
    const cur = this.getProject(id);
    if (!cur) return undefined;
    if (cur.hubIdHint === meta.hubIdHint && cur.operatingModel === meta.operatingModel) return { project: cur, changed: false };
    this.db.prepare('UPDATE projects SET hub_id_hint = ?, operating_model = ? WHERE id = ?').run(meta.hubIdHint, meta.operatingModel, id);
    return { project: this.getProject(id)!, changed: true };
  }

  listZoneAliases(projectId: string): ZoneAlias[] {
    return (this.db.prepare('SELECT raw_key, zone_key, label FROM zone_aliases WHERE project_id = ? ORDER BY raw_key').all(projectId) as Row[])
      .map((r) => ({ rawKey: r.raw_key, zoneKey: r.zone_key, label: r.label ?? null }));
  }

  setZoneAlias(projectId: string, a: ZoneAlias): void {
    this.db.prepare(`INSERT INTO zone_aliases (project_id, raw_key, zone_key, label) VALUES (?, ?, ?, ?)
      ON CONFLICT(project_id, raw_key) DO UPDATE SET zone_key = excluded.zone_key, label = excluded.label`).run(projectId, a.rawKey, a.zoneKey, a.label);
  }

  deleteZoneAlias(projectId: string, rawKey: string): void {
    this.db.prepare('DELETE FROM zone_aliases WHERE project_id = ? AND raw_key = ?').run(projectId, rawKey);
  }
}
