import { execFile } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { AppEvent, FsRoot, FsRootsResult } from '@af/shared';
import { bashWrites } from './bash-writes.ts';

const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/** Paths a tool call writes: Write/Edit file_path, or Bash redirect targets. */
function writtenPaths(e: AppEvent, cwd: string): string[] {
  if (e.t !== 'tool.called') return [];
  const inp = (e.input ?? {}) as Record<string, unknown>;
  if (EDIT_TOOLS.has(e.name) && typeof inp.file_path === 'string') return [inp.file_path];
  if (e.name === 'Bash' && typeof inp.command === 'string') return bashWrites(inp.command, cwd);
  return [];
}

const real = (p: string): string => { try { return realpathSync(p); } catch { return p; } };

/** First dir at/above `p` that has a `.git` (dir or file); null when none. Does not call git. */
export function repoTop(p: string): string | null {
  let d = resolve(p);
  for (;;) {
    if (existsSync(join(d, '.git'))) return d;
    const up = dirname(d);
    if (up === d) return null;
    d = up;
  }
}

/** Worktree paths from `git worktree list --porcelain`; [] on any error. */
export function worktreesOf(top: string): Promise<string[]> {
  return new Promise((res) => {
    execFile('git', ['worktree', 'list', '--porcelain'], { cwd: top }, (err, out) => {
      if (err) return res([]);
      res(out.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9).trim()).filter(Boolean));
    });
  });
}

const isFile = (p: string): boolean => { try { return statSync(p).isFile(); } catch { return false; } };

/** The only event types sessionRoots reads (the route loads just these, not the whole transcript). */
export const ROOT_EVENT_TYPES = ['tool.called', 'files.touched'];

/** Each item once, at its last occurrence (order of last occurrences kept). */
export function lastUnique<T>(xs: T[]): T[] {
  const seen = new Set<T>();
  const out: T[] = [];
  for (let i = xs.length - 1; i >= 0; i--) if (!seen.has(xs[i])) { seen.add(xs[i]); out.push(xs[i]); }
  return out.reverse();
}

export async function sessionRoots(cwd: string, events: AppEvent[]): Promise<FsRootsResult> {
  const cwdR = real(cwd);
  // Written paths in event order (each once, at its last write), resolved against cwd.
  const all: string[] = [];
  for (const e of events) {
    const ps = e.t === 'files.touched' ? e.paths : writtenPaths(e, cwd);
    for (const p of ps) all.push(isAbsolute(p) ? p : resolve(cwd, p));
  }
  const written = lastUnique(all);
  const tops = new Map<string, string | null>();
  const topOf = (p: string): string | null => {
    if (!tops.has(p)) tops.set(p, repoTop(p));
    return tops.get(p)!;
  };
  let recentFile: string | null = null;
  for (let i = written.length - 1; i >= 0; i--) {
    if (existsSync(written[i])) { recentFile = real(written[i]); break; }
  }
  const recent = recentFile ? real(topOf(recentFile) ?? cwdR) : cwdR;

  // Edited repos, most recently edited first.
  const edited: string[] = [];
  for (let i = written.length - 1; i >= 0; i--) {
    const top = topOf(existsSync(written[i]) ? real(written[i]) : written[i]);
    if (top && !edited.includes(real(top))) edited.push(real(top));
  }
  const wts: string[] = [];
  for (const top of edited) for (const w of await worktreesOf(top)) { const r = real(w); if (!edited.includes(r) && !wts.includes(r)) wts.push(r); }

  const ordered: string[] = [cwdR];
  const add = (p: string) => { if (!ordered.includes(p)) ordered.push(p); };
  add(recent);
  edited.forEach(add);
  wts.forEach(add);

  const label = (p: string) => {
    const rel = relative(cwdR, p);
    return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : basename(p);
  };
  const roots: FsRoot[] = ordered.map((p) => ({
    path: p,
    label: label(p),
    kind: p === cwdR ? 'cwd' : isFile(join(p, '.git')) ? 'worktree' : 'repo',
    exists: existsSync(p),
  }));
  return { roots, recent, recentFile };
}
