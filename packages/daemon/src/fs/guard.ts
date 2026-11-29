import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { Repo } from '../store/repo.ts';
import { AppError } from '../util/errors.ts';

const real = (p: string): string | null => {
  try { return realpathSync(p); } catch { return null; }
};

const within = (p: string, base: string): boolean => p === base || p.startsWith(base.endsWith(sep) ? base : base + sep);

/** Real paths of every visible project root and every session cwd (a deleted one keeps its nearest-real-ancestor form, so it yields 404 not 403). */
export function allowedBases(repo: Repo): string[] {
  const all = [...repo.listVisibleProjects().map((p) => p.root), ...repo.listSessions().map((s) => s.cwd)];
  return [...new Set(all.map(realish))];
}

/** Realpath of the nearest existing ancestor of `p` plus the missing remainder (for authorizing paths that do not exist). */
function realish(p: string): string {
  const rest: string[] = [];
  let d = resolve(p);
  for (;;) {
    const r = real(d);
    if (r !== null) return join(r, ...rest.reverse());
    if (d === dirname(d)) return d;
    rest.push(basename(d));
    d = dirname(d);
  }
}

/** The `gitdir:` of the linked worktree holding `p` (its nearest `.git` is a file), else null. */
function linkedGitDir(p: string): string | null {
  for (let d = p; d !== dirname(d); d = dirname(d)) {
    const g = join(d, '.git');
    if (!existsSync(g)) continue;
    if (!statSync(g).isFile()) return null;
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(g, 'utf8'));
    return m ? resolve(d, m[1]) : null;
  }
  return null;
}

const linkedGit = (r: string): string | null => {
  try { return linkedGitDir(r); } catch { return null; }
};

/** Real path of the repo a linked worktree belongs to: its `.git` file must point at `<top>/.git/worktrees/<name>`; else null. */
function worktreeRepoTop(r: string): string | null {
  const git = linkedGit(r);
  if (!git) return null;
  const wts = dirname(git);
  const dotGit = dirname(wts);
  if (basename(wts) !== 'worktrees' || basename(dotGit) !== '.git') return null;
  return real(dirname(dotGit));
}

/** Validates a root the client asked for; returns its realpath. 403 if `/`, home, an ancestor of home, or not under an allowed base
 *  (decided before existence, so 404 never leaks which paths exist); 404 if missing but under an allowed base. */
export function assertRoot(root: string, bases: string[], home: string = homedir()): string {
  const h = real(home) ?? resolve(home);
  const tooBroad = (p: string): boolean => p === dirname(p) || within(h, p);
  // Bases that are `/`, home or an ancestor of home would let everything through: never honoured.
  const ok = bases.filter((b) => !tooBroad(b));
  const r = real(root);
  const target = r ?? realish(root);
  if (tooBroad(target)) throw new AppError(403, 'root not allowed');
  if (r === null) {
    if (ok.some((b) => within(target, b))) throw new AppError(404, 'root not found');
    throw new AppError(403, 'root not allowed');
  }
  if (ok.some((b) => within(r, b))) return r;
  const top = worktreeRepoTop(r);
  if (top && ok.some((b) => within(top, b))) return r;
  throw new AppError(403, 'root not allowed');
}

/** Resolves `rel` under `root` (a realpath from assertRoot); anything escaping it, incl. via symlinks, is 403. */
export function resolveInside(root: string, rel: string): string {
  if (isAbsolute(rel)) throw new AppError(403, 'absolute path not allowed');
  const joined = join(root, rel);
  if (!within(joined, root)) throw new AppError(403, 'outside root'); // lexical `..` escape: 403 even if the target is missing
  const p = real(joined);
  if (p === null) throw new AppError(404, 'not found');
  if (!within(p, root)) throw new AppError(403, 'outside root');
  return p;
}
