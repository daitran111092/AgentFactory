import { randomInt } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import chokidar from 'chokidar';
import { sessionIdOf, type AppEvent, type SessionLineDTO } from '@af/shared';
import type { Repo } from '../store/repo.ts';
import type { EventBus } from '../events/bus.ts';
import { REBUILD_WINDOW_MS } from '../agents/tracker.ts';
import { carryOver, deriveSessionLine, PLAN_PATH, SPEC_PATH, writtenPaths, type LedgerInput, type LineInput } from './derive-line.ts';
import { reduceReports } from './derive-reported.ts';
import { backlogRefsOf, parseBacklog } from './line-sources.ts';
import { insertMarkers, matchBacklogItems, type MatchedItem } from './work-units.ts';
import { inRepo, ledgerRefOfEvent } from './ledger-ref.ts';
import { archiveBacklogItem, backlogWriteRefusal, ConfirmError } from './confirm.ts';
import { AppError } from '../util/errors.ts';

export type WatchFn = (dir: string, onChange: () => void) => () => void;
/** `newUnitId`: candidate work-unit id (tests); the tracker still skips ids already taken. */
export interface LineTrackerDeps { repo: Repo; bus: EventBus; now?: () => number; watch?: WatchFn; debounceMs?: number; newUnitId?: () => string;
  /** Applied to every derived line before it is committed (ci-tracker: PRs + CI of rockets). */
  decorate?: (l: SessionLineDTO) => SessionLineDTO }
type Read = { mtimeMs: number; size: number; text: string | null };

const RELEVANT = new Set<AppEvent['t']>(['tool.called', 'tool.result', 'agent.spawned', 'agent.finished', 'files.touched',
  'session.created', 'session.updated', 'turn.finished', 'interaction.raised', 'interaction.resolved', 'message.user', 'session.reviewed', 'line.reported']);
const OWN = ['line.updated', 'line.removed'];
const LEDGER_HEAD = /^#\s*SDD ledger\s*[—–-]+\s*plan:\s*(.+?)\s*$/m;

const chokidarWatch: WatchFn = (dir, onChange) => {
  const w = chokidar.watch(dir, { ignoreInitial: true, depth: 0 });
  w.on('all', onChange);
  w.on('error', () => {});
  return () => { void w.close(); };
};
const read = (p: string): string | null => { try { return readFileSync(p, 'utf8'); } catch { return null; } };
const sig = (l: SessionLineDTO): string => JSON.stringify({ ...l, updatedAt: '' });
const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
const randomUnitId = (): string => Array.from({ length: 6 }, () => ID_CHARS[randomInt(ID_CHARS.length)]).join('');
const WORK_UNIT_ID = /^bl:([a-z0-9]{6})(?:#|$)/;
/** A present item's last_seen is refreshed at most this often while its file doesn't change. */
const SEEN_REFRESH_MS = 60_000;

/** Session Line for every session (spec session-line §5). */
/** Per-recompute cache of the busy check: other sessions' backlog refs, and the verdict per backlog path. */
interface BusyMemo { refs: Map<string, Set<string>>; verdict: Map<string, boolean> }

export class LineTracker {
  private byId = new Map<string, SessionLineDTO>();
  private watched = new Map<string, Map<string, () => void>>();   // session → ledger dir → unwatch
  private blDirs = new Map<string, Set<string>>();               // session → backlog dirs (kept out of ledger unwatch)
  private seen = new Map<string, Map<string, string>>();           // session → ledger dir → last progress.md read
  private cache = new Map<string, Read>();
  /** backlog path → last match; `pending`: marked text still to write (deferred while a session that touched it is busy). */
  private matchedBy = new Map<string, { read: Read; md: string; matched: MatchedItem[]; gone: { id: string; text: string; lastSeen: number }[];
    pending: string | null; seenAt: number }>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private off: (() => void) | null = null;

  constructor(private d: LineTrackerDeps) {}

  start(): void {
    const now = (this.d.now ?? Date.now)();
    for (const l of this.d.repo.listLines()) {
      if (!this.d.repo.getSession(l.sessionId)) { this.d.repo.deleteLine(l.sessionId); continue; }
      this.byId.set(l.sessionId, l);
    }
    for (const s of this.d.repo.listSessions()) {
      if (now - Date.parse(s.updatedAt) <= REBUILD_WINDOW_MS) this.recompute(s.id, { skipEmpty: true });
    }
    this.off = this.d.bus.subscribe((e) => this.onEvent(e));
  }

  stop(): void {
    this.off?.(); this.off = null;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const m of this.watched.values()) for (const u of m.values()) u();
    this.watched.clear();
  }

  list(): SessionLineDTO[] { return [...this.byId.values()]; }
  get(sessionId: string): SessionLineDTO | undefined { return this.byId.get(sessionId); }
  /** The line, computing it now for a session outside the boot window (GET /api/sessions/:id/line). */
  ensure(sessionId: string): SessionLineDTO | undefined {
    if (!this.byId.has(sessionId)) this.recompute(sessionId);
    return this.byId.get(sessionId);
  }

  /**
   * Confirm a delivered rocket (POST /api/sessions/:id/line/confirm): a Done backlog rocket's item moves to
   * `.backlogs/archive/<slug>.md`; a backlog item shipped by an outcome (merged / pr / released, not in Done) is recorded as
   * `bl:<id>@shipped` and its backlog line is left alone; any other rocket is recorded as confirmed; the line recomputes now.
   * Throws ConfirmError (409) when the unit isn't a delivered rocket of this session's line.
   */
  confirm(sessionId: string, unitId: string): void {
    const s = this.d.repo.getSession(sessionId);
    if (!s) throw new AppError(404, 'Session not found');
    this.recompute(sessionId);
    const u = this.byId.get(sessionId)?.units.find((x) => x.id === unitId);
    if (!u || u.kind !== 'rocket' || u.station !== 'delivered') throw new ConfirmError('Not a delivered rocket of this line');
    const wu = WORK_UNIT_ID.exec(unitId);
    if (unitId.startsWith('bl:') && u.outcome && u.outcome !== 'done') {
      // A built item shipped by an outcome (not in Done): nothing to archive — recorded like any other rocket.
      this.d.repo.confirmUnit(sessionId, `${unitId}@shipped`);
    } else if (wu) {
      const m = u.path ? this.matchedBy.get(u.path)?.matched.find((x) => x.id === wu[1]) : undefined;
      if (u.outcome !== 'done' || !u.path || !m) throw new ConfirmError('Not a delivered backlog item');
      archiveBacklogItem(u.path, m.item.key, s.cwd, m.id);
      this.cache.delete(u.path);
    } else if (unitId.startsWith('bl:')) {
      const prefix = `bl:${u.path}#`;
      if (u.outcome !== 'done' || !u.path || !unitId.startsWith(prefix)) throw new ConfirmError('Not a delivered backlog item');
      archiveBacklogItem(u.path, unitId.slice(prefix.length), s.cwd);
      this.cache.delete(u.path);
    } else {
      this.d.repo.confirmUnit(sessionId, unitId);
    }
    this.recompute(sessionId);
  }

  flush(): void {
    for (const id of [...this.timers.keys()]) { clearTimeout(this.timers.get(id)!); this.timers.delete(id); this.recompute(id); }
  }

  private onEvent(e: AppEvent): void {
    try {
      if (OWN.includes(e.t)) return;
      if (e.t === 'session.removed') { this.drop(e.sessionId); return; }
      if (!RELEVANT.has(e.t)) return;
      const sid = sessionIdOf(e);
      if (sid && this.d.repo.getSession(sid)) this.schedule(sid);
    } catch (err) { console.error('[line] event handling failed', err); }
  }

  private schedule(sid: string): void {
    if (!this.off) return;
    if (this.timers.has(sid)) return;
    this.timers.set(sid, setTimeout(() => { this.timers.delete(sid); this.recompute(sid); }, this.d.debounceMs ?? 300));
  }

  private readCached(p: string): string | null { return this.readEntry(p)?.text ?? null; }
  private readEntry(p: string): Read | null {
    try {
      const { mtimeMs: m, size } = statSync(p);
      const c = this.cache.get(p);
      if (c && c.mtimeMs === m && c.size === size) return c;
      const e = { mtimeMs: m, size, text: read(p) };
      this.cache.set(p, e);
      return e;
    } catch { return null; }
  }

  /**
   * A touched backlog with work-unit ids (spec work-units §2): match its items against the DB, persist the ids, and
   * write the missing `<!-- af:… -->` markers when the file is ours, unchanged since the read and no session that
   * touched it is running/waiting (deferred: a later recompute writes). A refused/failed write or a file changed since
   * the read is not retried until the file changes. After the write every item has a marker ⇒ the watcher's recompute
   * writes nothing.
   *
   * Gone units (rows no item carries any more — they are never deleted) are passed only to a session that was alive
   * while the item was still in the file: `last_seen >= since` (the session's start). last_seen is when the tracker last
   * read the file with the item in it: refreshed on every changed read, at most once a minute on unchanged ones, and one
   * last time by the read that finds the item gone (it was there until then) — so it never undershoots the departure
   * by more than a minute of tracker time (daemon down: by the downtime). first_seen is not used: it is when the row
   * was made, which can be long after the item was written (rows of files older than this feature), so it cannot show
   * that an item did not exist yet — and an item added after the session's last event binds like any present item does.
   */
  private backlogInput(path: string, firstSeq: number, projectRoot: string, cwd: string, since: number, busy: () => boolean): NonNullable<LineInput['backlogs']>[number] {
    const r = this.readEntry(path);
    if (!r || r.text === null) return { path, md: null, firstSeq };
    const now = (this.d.now ?? Date.now)();
    let memo = this.matchedBy.get(path);
    if (!memo || memo.read !== r) {
      const items = parseBacklog(r.text);
      const taken = new Set(items.flatMap((it) => (it.marker ? [it.marker] : [])));
      const { matched, assign } = matchBacklogItems(items, this.d.repo.listWorkUnits(path), () => this.newUnitId(taken));
      const ids = new Set(matched.map((m) => m.id));
      // Items of the previous read that this one no longer has were in the file until now.
      if (memo) this.d.repo.touchWorkUnits(memo.matched.map((m) => m.id).filter((id) => !ids.has(id)));
      this.d.repo.upsertWorkUnits(projectRoot, matched.map((m) => ({ id: m.id, path, text: m.item.text, section: m.item.section })));
      // Rows of this file that no item carries any more stay in the DB with their last text: their work is remembered.
      const gone = this.d.repo.listWorkUnits(path).filter((k) => !ids.has(k.id)).map((k) => ({ id: k.id, text: k.text, lastSeen: Date.parse(k.lastSeen) }));
      memo = { read: r, md: r.text, matched, gone, pending: insertMarkers(r.text, assign, items), seenAt: now };
      this.matchedBy.set(path, memo);
    } else if (now - memo.seenAt >= SEEN_REFRESH_MS) {
      this.d.repo.touchWorkUnits(memo.matched.map((m) => m.id));
      memo.seenAt = now;
    }
    if (memo.pending !== null && !busy()) this.writeMarkers(path, cwd, memo);
    const gone = memo.gone.filter((g) => !(g.lastSeen < since)).map((g) => ({ id: g.id, text: g.text })); // unreadable times ⇒ kept
    return { path, md: memo.md, firstSeq, matched: memo.matched, gone };
  }

  private writeMarkers(path: string, cwd: string, memo: { read: Read; md: string; pending: string | null }): void {
    const next = memo.pending!;
    memo.pending = null;
    if (backlogWriteRefusal(path, cwd) !== null || !this.unchangedSince(path, memo.read)) return;
    try { writeFileSync(path, next); } catch (err) { console.warn('[line] backlog marker write failed', path, (err as Error).message); return; }
    this.cache.delete(path);
    const now = this.readEntry(path);
    if (now && now.text === next) { memo.md = next; memo.read = now; }
  }

  /**
   * A session that touched `path` is mid-turn (running/waiting): its agent may be editing the file right now.
   * Other sessions' refs are read fresh from their events (their own recompute may not have run yet); this only
   * happens while a marker write is pending. `memo` (one per recompute) keeps each other session's refs and each verdict.
   */
  private busyOn(path: string, sid: string, refs: Set<string>, memo: BusyMemo): boolean {
    const known = memo.verdict.get(path);
    if (known !== undefined) return known;
    let busy = false;
    for (const o of this.d.repo.listSessions()) {
      if (o.state !== 'running' && o.state !== 'waiting') continue;   // cheap checks first: idle sessions are never read
      if (o.id === sid) { if (refs.has(path)) { busy = true; break; } continue; }
      let theirs = memo.refs.get(o.id);
      if (!theirs) {
        theirs = new Set(backlogRefsOf(this.d.repo.eventsForSession(o.id, { excludeTypes: [...OWN, 'message.assistant', 'tool.result'] }), o.cwd).keys());
        memo.refs.set(o.id, theirs);
      }
      if (theirs.has(path)) { busy = true; break; }
    }
    memo.verdict.set(path, busy);
    return busy;
  }

  private unchangedSince(path: string, r: Read): boolean {
    try { const st = statSync(path); return st.mtimeMs === r.mtimeMs && st.size === r.size; } catch { return false; }
  }

  private newUnitId(taken: Set<string>): string {
    for (let i = 0; i < 1000; i++) {
      const id = (this.d.newUnitId ?? randomUnitId)();
      if (!taken.has(id) && !this.d.repo.hasWorkUnit(id)) { taken.add(id); return id; }
    }
    throw new Error('no free work-unit id');
  }

  private drop(sid: string): void {
    for (const u of this.watched.get(sid)?.values() ?? []) u();
    this.watched.delete(sid);
    this.seen.delete(sid);
    this.blDirs.delete(sid);
    const t = this.timers.get(sid); if (t) clearTimeout(t); this.timers.delete(sid);
    this.d.repo.deleteLine(sid);
    if (this.byId.delete(sid)) this.d.bus.publish({ t: 'line.removed', sessionId: sid });
  }

  recompute(sid: string, opts: { skipEmpty?: boolean } = {}): void {
    try {
      const s = this.d.repo.getSession(sid);
      if (!s) return;
      const cwd = resolve(s.cwd);
      const abs = (p: string) => resolve(s.cwd, p);
      // A spec/plan is read inside cwd, or in a linked worktree of cwd's repo (`git worktree add ../repo-x`).
      const readable = (p: string) => inRepo(abs(p), cwd);
      const events = this.d.repo.eventsForSession(sid, { excludeTypes: [...OWN, 'message.assistant', 'tool.result'] });
      // Only main's last message is read (awaiting ✋): the rest of the chat text is never needed here.
      const said = this.d.repo.lastAssistant(sid);
      if (said) { const at = events.findIndex((e) => e.seq > said.seq); events.splice(at < 0 ? events.length : at, 0, said); }
      if (opts.skipEmpty && !events.length && !this.byId.has(sid)) return;   // boot: no line until the first relevant event
      const works = reduceReports(events);
      const files: Record<string, string | null> = {};
      const seen = this.seen.get(sid) ?? new Map<string, string>();
      this.seen.set(sid, seen);
      const first = new Map<string, number>();
      // Report mode (spec reported-line §4): the reports name the docs; nothing is inferred from writes or ledgers.
      for (const e of works.length ? [] : events) {
        // Write/Edit file_path or Bash redirect targets (`cat > docs/specs/x.md <<EOF`).
        for (const p of writtenPaths(e, s.cwd)) {
          if ((SPEC_PATH.test(p) || PLAN_PATH.test(p)) && !(p in files)) files[p] = readable(p) ? this.readCached(abs(p)) : null;
        }
        const dir = ledgerRefOfEvent(e, s.cwd);
        if (dir && !first.has(dir) && (existsSync(dir) || seen.has(dir))) first.set(dir, e.seq);
      }
      for (const w of works) for (const p of [...w.specs, w.plan]) if (p && !(p in files)) files[p] = readable(p) ? this.readCached(abs(p)) : null;
      const ledgers: LedgerInput[] = [];
      const watching = this.watched.get(sid) ?? new Map<string, () => void>();
      this.watched.set(sid, watching);
      for (const [dir, firstSeq] of first) {
        const exists = existsSync(dir);
        let md = exists ? read(join(dir, 'progress.md')) : null;
        if (md !== null) seen.set(dir, md);
        const gone = !exists && seen.has(dir);
        if (gone) md = seen.get(dir) ?? null;
        const root = dirname(dirname(dirname(dir)));
        const raw = (md && LEDGER_HEAD.exec(md)?.[1]) || (exists ? read(join(dir, 'plan-path'))?.trim() : null) || null;
        const abs = raw ? resolve(root, raw) : null;
        const planPath = abs && abs.startsWith(root + sep) ? abs : null;
        if (planPath && !(planPath in files)) files[planPath] = this.readCached(planPath);
        ledgers.push({ dir, planPath, md, firstSeq, gone });
        if (exists && !watching.has(dir)) watching.set(dir, (this.d.watch ?? chokidarWatch)(dir, () => this.schedule(sid)));
        if (!exists && watching.has(dir)) { watching.get(dir)!(); watching.delete(dir); }
      }
      const blDirs = this.blDirs.get(sid) ?? new Set<string>();
      this.blDirs.set(sid, blDirs);
      const backlogs: NonNullable<LineInput['backlogs']> = [];
      const projectRoot = this.d.repo.getProject(s.projectId)?.root ?? cwd;
      const refs = backlogRefsOf(events, s.cwd);
      const touched = new Set(refs.keys());
      const busyMemo: BusyMemo = { refs: new Map(), verdict: new Map() };
      // The session's start: its creation, or its first event when that is earlier (gone units, see backlogInput).
      const starts = [s.createdAt, events[0]?.at].map((x) => Date.parse(x ?? '')).filter((n) => !Number.isNaN(n));
      const since = starts.length ? Math.min(...starts) : -Infinity;
      for (const [path, firstSeq] of refs) {
        backlogs.push(this.backlogInput(path, firstSeq, projectRoot, s.cwd, since, () => this.busyOn(path, sid, touched, busyMemo)));
        const bdir = dirname(path);
        blDirs.add(bdir);
        if (!watching.has(bdir) && existsSync(bdir)) watching.set(bdir, (this.d.watch ?? chokidarWatch)(bdir, () => this.schedule(sid)));
      }
      for (const [dir, unwatch] of [...watching]) if (!first.has(dir) && !blDirs.has(dir)) { unwatch(); watching.delete(dir); }
      const at = new Date((this.d.now ?? Date.now)()).toISOString();
      const prev = this.byId.get(sid) ?? null;
      const confirmed = this.d.repo.listConfirmed(sid);
      const line = carryOver(deriveSessionLine({ sessionId: sid, cwd: s.cwd, events, files, ledgers, backlogs, confirmed, prev, now: at }), prev, confirmed);
      let out = line;
      try { out = this.d.decorate ? this.d.decorate(line) : line; } catch (err) { console.error('[line] decorate failed', sid, err); }
      this.commit(out);
    } catch (err) { console.error('[line] recompute failed', sid, err); }
  }

  private commit(l: SessionLineDTO): void {
    const prev = this.byId.get(l.sessionId);
    if (prev && sig(prev) === sig(l)) return;
    this.byId.set(l.sessionId, l);
    this.d.repo.upsertLine(l);
    const ev = this.d.bus.publish({ t: 'line.updated', line: l });
    this.d.repo.pruneLineEvents(l.sessionId, ev.seq);
  }
}