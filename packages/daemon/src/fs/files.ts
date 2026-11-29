import { execFile } from 'node:child_process';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import type { FsFilesResult } from '@af/shared';

export const MAX_FILES = 50_000;

const within = (p: string, base: string): boolean => p === base || p.startsWith(base.endsWith(sep) ? base : base + sep);

/** stdout of a git command in `cwd`; null on any failure (not a repo, no git, timeout). Never throws. */
const git = (cwd: string, args: string[]): Promise<string | null> =>
  new Promise((done) => {
    try {
      execFile('git', args, { cwd, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, timeout: 10_000 }, (err, stdout) => done(err ? null : stdout));
    } catch { done(null); }
  });

const exists = (p: string): Promise<boolean> => lstat(p).then(() => true, () => false);

/** A listed git path is a real file: not deleted, not a directory (submodule gitlink) nor a symlink to one. */
async function isFileish(p: string): Promise<boolean> {
  try {
    const st = await lstat(p);
    if (st.isDirectory()) return false;
    if (st.isSymbolicLink()) return !(await stat(p).then((t) => t.isDirectory(), () => false));
    return true;
  } catch { return false; }
}

/** macOS Finder noise — never worth opening. */
const JUNK = '.DS_Store';
const isJunk = (p: string): boolean => p === JUNK || p.endsWith('/' + JUNK);

/** Collector that stops accepting after `limit` files and remembers that it had to. */
class Sink {
  readonly files: string[] = [];
  truncated = false;
  constructor(private readonly limit: number) {}
  /** false once full (the entry that would exceed the limit marks truncation instead of being added). */
  add(p: string): boolean {
    if (this.files.length >= this.limit) { this.truncated = true; return false; }
    this.files.push(p);
    return true;
  }
}

const inNodeModules = (p: string): boolean => p === 'node_modules' || p.startsWith('node_modules/') || p.includes('/node_modules/');

/**
 * `dir` is inside a git repo: tracked + untracked files, plus git-ignored *files* (e.g. `.claude/settings.local.json`);
 * ignored *directories* (dist/, build/ …) and anything under node_modules stay out. Relative to `dir`.
 * Returns false when git says it isn't one.
 */
async function viaGit(dir: string, prefix: string, sink: Sink, root: string): Promise<boolean> {
  if (await git(dir, ['rev-parse', '--show-toplevel']) === null) return false;
  const [out, ignored] = await Promise.all([
    git(dir, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']),
    git(dir, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory']),
  ]);
  if (out === null) return false;
  // `dir` itself is git-ignored (e.g. repo/dist): git would list nothing, so let the caller walk it plainly.
  if ((ignored ?? '').split('\0').includes('./')) return false;
  const seen = new Set<string>();
  // Ignored entries ending in '/' are whole ignored directories: skipped (only ignored single files are wanted).
  const extra = (ignored ?? '').split('\0').filter((p) => p && !p.endsWith('/'));
  for (const p of [...out.split('\0'), ...extra]) {
    if (!p || seen.has(p) || inNodeModules(p) || isJunk(p)) continue;
    seen.add(p);
    if (p.endsWith('/')) { // untracked nested repo: git lists the directory itself
      if (!await walk(join(dir, p), prefix + p, sink, root)) return true;
      continue;
    }
    if (!await isFileish(join(dir, p))) continue; // deleted but still in the index, gitlink, link to a dir
    if (!sink.add(prefix + p)) return true;
  }
  return true;
}

/** Walks `dir`; git is asked only when `probe` (the root, a nested repo) or the directory has a `.git` — not for every folder. Returns false once the sink is full. */
async function walk(dir: string, prefix: string, sink: Sink, root: string, probe = true): Promise<boolean> {
  if ((probe || await exists(join(dir, '.git'))) && await viaGit(dir, prefix, sink, root)) return !sink.truncated;
  let dirents;
  try { dirents = await readdir(dir, { withFileTypes: true }); } catch { return true; }
  for (const d of dirents) {
    if (d.name === '.git' || d.name === 'node_modules' || d.name === JUNK) continue;
    const full = join(dir, d.name);
    if (d.isDirectory()) {
      if (!await walk(full, `${prefix}${d.name}/`, sink, root, false)) return false;
    } else if (d.isSymbolicLink()) {
      try {
        const rp = await realpath(full);
        if (!within(rp, root) || (await stat(rp)).isDirectory()) continue;
      } catch { continue; } // broken link
      if (!sink.add(prefix + d.name)) return false;
    } else if (d.isFile()) {
      if (!sink.add(prefix + d.name)) return false;
    }
  }
  return true;
}

/** Every file under `root` (relative, `/`-separated) except `.git`, `node_modules`, `.DS_Store` and, in git repos, git-ignored directories (ignored files are kept). */
export async function listAllFiles(root: string, opts: { limit?: number } = {}): Promise<FsFilesResult> {
  const sink = new Sink(opts.limit ?? MAX_FILES);
  await walk(root, '', sink, root);
  return { files: sink.files, truncated: sink.truncated };
}
