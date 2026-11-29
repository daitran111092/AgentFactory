import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { LinePr, LineUnit, SessionLineDTO } from '@af/shared';
import type { Repo } from '../store/repo.ts';
import type { CiRepo, PrCall, PrWatch } from '../store/ci.ts';
import { parsePrView, parseStatuses, prOfText, prTargetOf, PR_VIEW_FIELDS, type GhResult, type GhRunner, type PrRef } from './gh.ts';

export const OPEN_MS = 120_000;
export const PENDING_MS = 30_000;
export const WATCH_MS = 7 * 86_400_000;
export const NO_CI_MS = 600_000;
export const BACKOFF = [60_000, 120_000, 240_000, 480_000, 900_000];
export const MAX_CALL_TRIES = 3;

export interface CiTrackerDeps {
  repo: Repo; ci: CiRepo; gh: GhRunner;
  /** The session's line must be rebuilt (LineTracker.recompute). */
  onChange(sessionId: string): void;
  now?: () => number; tickMs?: number;
  poll?: { openMs: number; pendingMs: number };
  ghCwd?: string;
}

const backoff = (n: number) => BACKOFF[Math.min(Math.max(n, 1), BACKOFF.length) - 1];
const firstLine = (r: GhResult) => r.stderr.split('\n').map((s) => s.trim()).find(Boolean) ?? `gh exit ${r.code}`;
const NOT_FOUND = /no pull requests found|could not find/i;
const sig = (p: PrWatch) => JSON.stringify({ ...p, nextPollAt: 0, fails: 0 });

/** CI of the PRs a session's `pr` commands opened (spec ci-status §3): polls gh, decorates the session's rockets. */
export class CiTracker {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private warning: string | null = null;
  /** Consecutive transient gh failures per call (`sid:seq`); in memory only — `attempts` counts not-found lookups. */
  private callFails = new Map<string, number>();
  /** `this.warning` was set by a call lookup (not a PR poll), so a working lookup may clear it. */
  private lookupWarn = false;

  constructor(private d: CiTrackerDeps) {}

  private now(): number { return (this.d.now ?? Date.now)(); }
  private get openMs() { return this.d.poll?.openMs ?? OPEN_MS; }
  private get pendingMs() { return this.d.poll?.pendingMs ?? PENDING_MS; }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, this.d.tickMs ?? 5_000);
    void this.tick();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }

  /** Rockets with `prSeqs` get their PRs (`prs`); a merged PR lifts outcome `pr` to `merged`. Registers seqs seen for the first time. */
  decorate(line: SessionLineDTO): SessionLineDTO {
    let failing = false, added = false;
    const units = line.units.map((u): LineUnit => {
      if (!u.prSeqs?.length) return u;
      const prs = new Map<string, { pr: PrWatch; out: LinePr }>();
      for (const seq of u.prSeqs) {
        const c = this.d.ci.getCall(line.sessionId, seq) ?? (added = true, this.register(line.sessionId, seq));
        if (c.status !== 'found' || !c.repo || c.number === null) { if (c.status === 'pending' && (c.attempts > 0 || this.callFails.has(`${c.sessionId}:${c.callSeq}`))) failing ||= this.warning !== null; continue; }
        const p = this.d.ci.getPr(c.repo, c.number);
        if (!p) continue;
        if (p.fails > 0) failing = true;
        prs.set(`${p.repo}#${p.number}`, { pr: p, out: this.toLinePr(p) });
      }
      if (!prs.size) return u;
      const list = [...prs.values()];
      const merged = list.some((x) => x.pr.prState === 'merged');
      return { ...u, prs: list.map((x) => x.out), ...(merged && u.outcome === 'pr' ? { outcome: 'merged' as const } : {}) };
    });
    if (added && this.timer) setTimeout(() => { void this.tick(); }, 0);
    const warning = line.warning ?? (failing && this.warning ? `CI: ${this.warning}` : null);
    return { ...line, units, warning };
  }

  private register(sessionId: string, seq: number): PrCall {
    const now = this.now();
    const e = this.d.repo.getEvent(sessionId, seq);
    const at = e ? Date.parse(e.at) : NaN;
    const old = !e || !Number.isFinite(at) || now - at > WATCH_MS;
    const c: PrCall = { sessionId, callSeq: seq, repo: null, number: null, status: old ? 'none' : 'pending', attempts: 0, nextTryAt: now,
      createdAt: Number.isFinite(at) ? at : now };
    this.d.ci.putCall(c);
    return c;
  }

  private toLinePr(p: PrWatch): LinePr {
    const ci = p.prState === 'closed' ? 'closed' : p.prState === 'open' ? 'open' : (p.ciState ?? 'pending');
    return { repo: p.repo, number: p.number, url: p.url, base: p.base, ci, since: p.ciStartedAt ?? p.mergedAt,
      finishedAt: p.ciFinishedAt, buildUrl: p.ciUrl, desc: p.ciDesc };
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const c of this.d.ci.dueCalls(this.now())) {
        try { await this.resolveCall(c); } catch (err) {
          console.error('[ci] resolve call failed', c.sessionId, c.callSeq, err);
          try { this.d.ci.putCall({ ...c, nextTryAt: this.now() + BACKOFF[0] }); } catch { /* DB trouble: next tick retries */ }
        }
      }
      for (const p of this.d.ci.duePrs(this.now())) {
        try { await this.pollPr(p); } catch (err) {
          console.error('[ci] poll failed', p.repo, p.number, err);
          try { this.d.ci.putPr({ ...p, nextPollAt: this.now() + BACKOFF[0] }); } catch { /* DB trouble: next tick retries */ }
        }
      }
    } catch (err) { console.error('[ci] tick failed', err); } finally { this.busy = false; }
  }

  private async resolveCall(c: PrCall): Promise<void> {
    const s = this.d.repo.getSession(c.sessionId);
    const e = this.d.repo.getEvent(c.sessionId, c.callSeq);
    const cmd = e && e.t === 'tool.called' && typeof e.input.command === 'string' ? e.input.command : null;
    if (!s || !e || e.t !== 'tool.called' || cmd === null) { this.d.ci.putCall({ ...c, status: 'none' }); return; }
    const res = this.d.repo.toolResult(c.sessionId, e.toolUseId);
    if (!res) {
      // The tool is still running: not a failed lookup, so no attempt is spent.
      this.d.ci.putCall({ ...c, status: this.now() - c.createdAt > WATCH_MS ? 'none' : 'pending', nextTryAt: this.now() + this.pendingMs });
      return;
    }
    let ref: PrRef | null = prOfText(res.summary);
    const key = `${c.sessionId}:${c.callSeq}`;
    let notify = false;
    if (!ref) {
      const t = prTargetOf(cmd, s.cwd);
      // The worktree is gone (removed after merge): nothing to look up, and no warning worth showing.
      if (!existsSync(t.dir)) { this.callFails.delete(key); this.d.ci.putCall({ ...c, status: 'none' }); return; }
      const r = await this.d.gh(['pr', 'view', ...(t.branch ? [t.branch] : []), '--json', PR_VIEW_FIELDS], t.dir);
      const notFound = r.code === 0 || NOT_FOUND.test(r.stderr);
      if (!notFound) {
        // gh missing / unauthenticated / offline / rate-limited: not a failed lookup. Keep trying (with backoff) until the call is too old.
        const n = (this.callFails.get(key) ?? 0) + 1;
        const first = this.warning === null || n === 1;
        this.callFails.set(key, n);
        this.warning = firstLine(r); this.lookupWarn = true;
        const old = this.now() - c.createdAt > WATCH_MS;
        if (old) this.callFails.delete(key);
        this.d.ci.putCall({ ...c, status: old ? 'none' : 'pending', nextTryAt: this.now() + backoff(n) });
        if (first) this.d.onChange(c.sessionId);
        return;
      }
      notify = this.lookupOk(key);
      const v = r.code === 0 ? parsePrView(r.stdout) : null;
      // A reused branch name can still have an older closed/merged PR: only an open one, or one merged after this call, is ours.
      const stale = v && v.state !== 'OPEN' && (v.state === 'CLOSED' || !(Date.parse(v.mergedAt ?? '') >= c.createdAt));
      ref = v && !stale ? v.ref : null;
    }
    if (!ref) {
      const attempts = c.attempts + 1;
      this.d.ci.putCall({ ...c, attempts, status: attempts >= MAX_CALL_TRIES ? 'none' : 'pending', nextTryAt: this.now() + backoff(attempts) });
      if (notify) this.d.onChange(c.sessionId);
      return;
    }
    this.d.ci.putCall({ ...c, status: 'found', repo: ref.repo, number: ref.number });
    if (!this.d.ci.getPr(ref.repo, ref.number)) {
      this.d.ci.putPr({ repo: ref.repo, number: ref.number, url: ref.url, base: null, prState: 'open', mergeSha: null, mergedAt: null,
        ciState: null, ciDesc: null, ciUrl: null, ciStartedAt: null, ciFinishedAt: null, done: false, nextPollAt: this.now(), fails: 0, createdAt: c.createdAt });
    }
    this.d.onChange(c.sessionId);
  }

  /** gh itself answered a lookup: the call's failure count resets, and a lookup-born warning clears. */
  private lookupOk(key: string): boolean {
    const had = this.callFails.delete(key);
    if (this.lookupWarn && this.callFails.size === 0) { this.warning = null; this.lookupWarn = false; return true; }
    return had;
  }

  private async pollPr(p0: PrWatch): Promise<void> {
    let p = { ...p0 };
    const before = sig(p0);
    const now = this.now();
    const fail = (r: GhResult) => {
      p.fails += 1; p.nextPollAt = now + backoff(p.fails);
      if (now - p.createdAt > WATCH_MS) p.done = true;
      const first = this.warning === null;
      this.warning = firstLine(r); this.lookupWarn = false;
      return first || p.fails === 1;
    };
    let notify = false;
    if (p.prState === 'open') {
      const r = await this.d.gh(['pr', 'view', p.url, '--json', PR_VIEW_FIELDS], this.d.ghCwd ?? tmpdir());
      const v = r.code === 0 ? parsePrView(r.stdout) : null;
      if (!v) { notify = fail(r); this.save(p, before, notify); return; }
      this.ok(p);
      p.base = v.base;
      if (v.state === 'MERGED' && v.mergeSha) { p.prState = 'merged'; p.mergeSha = v.mergeSha; p.mergedAt = v.mergedAt ?? new Date(now).toISOString(); }
      else if (v.state === 'CLOSED') { p.prState = 'closed'; p.done = true; }
      else if (now - p.createdAt > WATCH_MS) p.done = true;
      else p.nextPollAt = now + this.openMs;
    }
    if (p.prState === 'merged' && !p.done) {
      const r = await this.d.gh(['api', `repos/${p.repo}/commits/${p.mergeSha}/statuses?per_page=100`], this.d.ghCwd ?? tmpdir());
      if (r.code !== 0) { notify = fail(r); this.save(p, before, notify); return; }
      this.ok(p);
      const s = parseStatuses(r.stdout);
      if (!s) {
        if (now - Date.parse(p.mergedAt ?? '') > NO_CI_MS) { p.ciState = 'no-ci'; p.done = true; }
        else p.nextPollAt = now + this.pendingMs;
      } else {
        p = { ...p, ciState: s.state, ciDesc: s.desc, ciUrl: s.url, ciStartedAt: s.startedAt, ciFinishedAt: s.finishedAt };
        if (s.state === 'pending') p.nextPollAt = now + this.pendingMs; else p.done = true;
      }
    }
    this.save(p, before, notify);
  }

  /** A gh call worked: the PR's failure count and the tracker warning reset (the line drops its `CI:` warning). */
  private ok(p: PrWatch): void {
    if (p.fails > 0 || this.warning !== null) { p.fails = 0; this.warning = null; this.cleared = true; }
  }
  private cleared = false;

  private save(p: PrWatch, before: string, notify: boolean): void {
    this.d.ci.putPr(p);
    if (notify || this.cleared || sig(p) !== before) for (const sid of this.d.ci.sessionsOfPr(p.repo, p.number)) this.d.onChange(sid);
    this.cleared = false;
  }
}
