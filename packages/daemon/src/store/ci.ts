import type { Db } from './db.ts';

export type PrCallStatus = 'pending' | 'found' | 'none';
/** One `pr` command of a session (spec ci-status §3): which PR it opened, once known. */
export interface PrCall { sessionId: string; callSeq: number; repo: string | null; number: number | null; status: PrCallStatus; attempts: number; nextTryAt: number; createdAt: number }
export type PrState = 'open' | 'merged' | 'closed';
export type PrCiState = 'pending' | 'success' | 'failure' | 'error' | 'no-ci';
/** A watched PR: its GitHub state and the CI status of its merge commit. */
export interface PrWatch {
  repo: string; number: number; url: string; base: string | null; prState: PrState;
  mergeSha: string | null; mergedAt: string | null;
  ciState: PrCiState | null; ciDesc: string | null; ciUrl: string | null; ciStartedAt: string | null; ciFinishedAt: string | null;
  done: boolean; nextPollAt: number; fails: number; createdAt: number;
}

type Row = Record<string, unknown>;
const toCall = (r: Row): PrCall => ({
  sessionId: r.session_id as string, callSeq: Number(r.call_seq), repo: (r.repo as string | null) ?? null,
  number: r.number === null ? null : Number(r.number), status: r.status as PrCallStatus, attempts: Number(r.attempts),
  nextTryAt: Number(r.next_try_at), createdAt: Number(r.created_at),
});
const toPr = (r: Row): PrWatch => ({
  repo: r.repo as string, number: Number(r.number), url: r.url as string, base: (r.base as string | null) ?? null, prState: r.pr_state as PrState,
  mergeSha: (r.merge_sha as string | null) ?? null, mergedAt: (r.merged_at as string | null) ?? null,
  ciState: (r.ci_state as PrCiState | null) ?? null, ciDesc: (r.ci_desc as string | null) ?? null, ciUrl: (r.ci_url as string | null) ?? null,
  ciStartedAt: (r.ci_started_at as string | null) ?? null, ciFinishedAt: (r.ci_finished_at as string | null) ?? null,
  done: Number(r.done) === 1, nextPollAt: Number(r.next_poll_at), fails: Number(r.fails), createdAt: Number(r.created_at),
});

export class CiRepo {
  constructor(private db: Db) {}

  getCall(sessionId: string, callSeq: number): PrCall | undefined {
    const r = this.db.prepare('SELECT * FROM pr_calls WHERE session_id = ? AND call_seq = ?').get(sessionId, callSeq) as Row | undefined;
    return r ? toCall(r) : undefined;
  }
  putCall(c: PrCall): void {
    this.db.prepare(`INSERT OR REPLACE INTO pr_calls (session_id, call_seq, repo, number, status, attempts, next_try_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(c.sessionId, c.callSeq, c.repo, c.number, c.status, c.attempts, c.nextTryAt, c.createdAt);
  }
  dueCalls(now: number): PrCall[] {
    return (this.db.prepare("SELECT * FROM pr_calls WHERE status = 'pending' AND next_try_at <= ? ORDER BY next_try_at").all(now) as Row[]).map(toCall);
  }
  sessionsOfPr(repo: string, number: number): string[] {
    return (this.db.prepare("SELECT DISTINCT session_id FROM pr_calls WHERE status = 'found' AND repo = ? AND number = ?").all(repo, number) as Row[])
      .map((r) => r.session_id as string);
  }
  getPr(repo: string, number: number): PrWatch | undefined {
    const r = this.db.prepare('SELECT * FROM pr_watch WHERE repo = ? AND number = ?').get(repo, number) as Row | undefined;
    return r ? toPr(r) : undefined;
  }
  putPr(p: PrWatch): void {
    this.db.prepare(`INSERT OR REPLACE INTO pr_watch (repo, number, url, base, pr_state, merge_sha, merged_at, ci_state, ci_desc, ci_url,
      ci_started_at, ci_finished_at, done, next_poll_at, fails, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(p.repo, p.number, p.url, p.base, p.prState, p.mergeSha, p.mergedAt, p.ciState, p.ciDesc, p.ciUrl,
        p.ciStartedAt, p.ciFinishedAt, p.done ? 1 : 0, p.nextPollAt, p.fails, p.createdAt);
  }
  duePrs(now: number): PrWatch[] {
    return (this.db.prepare('SELECT * FROM pr_watch WHERE done = 0 AND next_poll_at <= ? ORDER BY next_poll_at').all(now) as Row[]).map(toPr);
  }
}
