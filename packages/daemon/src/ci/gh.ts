import { execFile } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';
import { shellSteps } from '../workflow/line-sources.ts';
import { branchOf, outcomeOf } from '../workflow/derive-line.ts';

export interface GhResult { code: number; stdout: string; stderr: string }
/** Runs `gh <args>` in `cwd`; never rejects (spawn failure ⇒ code -1, message in stderr). Injected so tests never reach GitHub. */
export type GhRunner = (args: string[], cwd: string) => Promise<GhResult>;

export function execGh(bin: { command: string; args: string[] }, timeoutMs = 15_000): GhRunner {
  return (args, cwd) => new Promise((done) => {
    execFile(bin.command, [...bin.args, ...args], { cwd, timeout: timeoutMs, maxBuffer: 1 << 20, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err && typeof (err as NodeJS.ErrnoException).code === 'string') { done({ code: -1, stdout: stdout ?? '', stderr: `${stderr ?? ''}${err.message}` }); return; }
      done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout: stdout ?? '', stderr: stderr ?? '' });
    });
  });
}

export interface PrRef { repo: string; number: number; url: string }
const PR_URL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g;

/** The last GitHub PR URL in a command's output (`gh pr create` prints it last). */
export function prOfText(text: string): PrRef | null {
  // A tool.result summary is cut with a trailing '…': a URL running into the cut may have lost digits.
  const all = [...text.matchAll(PR_URL)].filter((x) => !(text.endsWith('…') && x.index! + x[0].length === text.length - 1));
  const m = all.at(-1);
  return m ? { repo: m[1], number: Number(m[2]), url: m[0] } : null;
}

const unquote = (s: string) => s.replace(/^(['"])(.*)\1$/, '$2');

/** Where a `pr` command ran and the branch it names (`--head`/`-H`, else its `git push -u`), for `gh pr view <branch>`. */
export function prTargetOf(cmd: string, cwd: string): { dir: string; branch: string | null } {
  let dir: string | null = null, branch: string | null = null;
  for (const st of shellSteps(cmd, cwd).steps) {
    if (outcomeOf(st.seg) !== 'pr') continue;
    const c = /^\s*git\s+-C\s+("[^"]*"|'[^']*'|\S+)/.exec(st.seg)?.[1];
    const here = c ? (isAbsolute(unquote(c)) ? unquote(c) : resolve(st.cwd ?? cwd, unquote(c))) : (st.cwd ?? cwd);
    dir ??= here;
    const head = /\s(?:--head|-H)(?:\s+|=)("[^"]*"|'[^']*'|\S+)/.exec(st.seg)?.[1];
    const b = head ? unquote(head) : /^\s*git\b/.test(st.seg) ? branchOf(st.seg, 'pr') : null;
    if (b && b !== 'HEAD' && !b.includes('$')) branch = head ? b : (branch ?? b);
  }
  return { dir: dir ?? cwd, branch };
}

export const PR_VIEW_FIELDS = 'number,url,baseRefName,state,mergedAt,mergeCommit';
export interface PrView { state: 'OPEN' | 'MERGED' | 'CLOSED'; ref: PrRef; base: string | null; mergeSha: string | null; mergedAt: string | null }

export function parsePrView(stdout: string): PrView | null {
  try {
    const j = JSON.parse(stdout) as { url?: string; baseRefName?: string; state?: string; mergedAt?: string | null; mergeCommit?: { oid?: string } | null };
    const ref = prOfText(j.url ?? '');
    if (!ref || (j.state !== 'OPEN' && j.state !== 'MERGED' && j.state !== 'CLOSED')) return null;
    return { state: j.state, ref, base: j.baseRefName ?? null, mergeSha: j.mergeCommit?.oid ?? null, mergedAt: j.mergedAt ?? null };
  } catch { return null; }
}

export interface CiStatus { state: 'pending' | 'success' | 'failure' | 'error'; desc: string | null; url: string | null; startedAt: string; finishedAt: string | null }
type RawStatus = { context?: string; state?: string; created_at?: string; description?: string | null; target_url?: string | null };

/** `gh api repos/<r>/commits/<sha>/statuses` (newest first) → the combined CI state; null while there is none. */
export function parseStatuses(stdout: string): CiStatus | null {
  let list: RawStatus[];
  try { list = JSON.parse(stdout) as RawStatus[]; } catch { return null; }
  if (!Array.isArray(list) || !list.length) return null;
  const latest = new Map<string, RawStatus>();
  for (const s of list) if (s.context && !latest.has(s.context)) latest.set(s.context, s);
  const tops = [...latest.values()];
  if (!tops.length) return null;
  const has = (x: string) => tops.some((s) => s.state === x);
  const state: CiStatus['state'] = has('error') ? 'error' : has('failure') ? 'failure' : has('pending') ? 'pending' : 'success';
  const main = tops.find((s) => /jenkins/i.test(s.context ?? '')) ?? tops[0];
  const times = list.map((s) => s.created_at ?? '').filter(Boolean).sort();
  const ends = tops.map((s) => s.created_at ?? '').filter(Boolean).sort();
  return { state, desc: main.description ?? null, url: main.target_url ?? null, startedAt: times[0], finishedAt: state === 'pending' ? null : ends.at(-1) ?? null };
}
