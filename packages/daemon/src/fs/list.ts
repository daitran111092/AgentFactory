import { execFile } from 'node:child_process';
import { readdir, realpath, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import type { FsEntry, FsListResult } from '@af/shared';
import { resolveInside } from './guard.ts';

export const MAX_ENTRIES = 5000;

const within = (p: string, base: string): boolean => p === base || p.startsWith(base.endsWith(sep) ? base : base + sep);

/** Names git ignores in `dir` (real directories sent with a trailing `/`; a symlink never is — git dies with "beyond a symbolic
 *  link" and marks nothing). Never throws: non-repo / git missing → just `.git`. */
export async function ignoredNames(dir: string, names: { name: string; isDir: boolean }[]): Promise<Set<string>> {
  const out = new Set<string>(['.git']);
  if (names.length === 0) return out;
  const input = names.map((n) => (n.isDir ? `${n.name}/` : n.name)).join('\0') + '\0';
  await new Promise<void>((done) => {
    try {
      const child = execFile('git', ['check-ignore', '--stdin', '-z'], { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
        // exit 1 = nothing ignored; any other error (not a repo, no git) = nothing known
        if (!err) for (const p of stdout.split('\0')) if (p) out.add(p.endsWith('/') ? p.slice(0, -1) : p);
        done();
      });
      child.stdin?.on('error', () => {});
      child.stdin?.end(input);
    } catch { done(); }
  });
  return out;
}

export async function listDir(root: string, rel: string, opts: { limit?: number } = {}): Promise<FsListResult> {
  const dir = resolveInside(root, rel);
  const dirents = await readdir(dir, { withFileTypes: true });
  const items: { name: string; kind: FsEntry['kind']; isDir: boolean; size?: number; target?: FsEntry['target'] }[] = [];
  for (const d of dirents) {
    const full = join(dir, d.name);
    if (d.isSymbolicLink()) {
      let target: FsEntry['target'] = 'outside';
      let isDir = false;
      try {
        const rp = await realpath(full);
        if (within(rp, root)) {
          isDir = (await stat(rp)).isDirectory();
          target = isDir ? 'dir' : 'file';
        }
      } catch { /* broken link */ }
      items.push({ name: d.name, kind: 'symlink', isDir, target });
    } else if (d.isDirectory()) {
      items.push({ name: d.name, kind: 'dir', isDir: true });
    } else {
      let size: number | undefined;
      try { size = (await stat(full)).size; } catch { /* vanished */ }
      items.push({ name: d.name, kind: 'file', isDir: false, size });
    }
  }
  items.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const limit = opts.limit ?? MAX_ENTRIES;
  const kept = items.slice(0, limit);
  const ignored = await ignoredNames(dir, kept.map((i) => ({ name: i.name, isDir: i.kind === 'dir' })));
  const entries: FsEntry[] = kept.map((i) => {
    const e: FsEntry = { name: i.name, kind: i.kind, ignored: ignored.has(i.name) };
    if (i.size !== undefined) e.size = i.size;
    if (i.target) e.target = i.target;
    return e;
  });
  const dropped = items.length - kept.length;
  return dropped > 0 ? { entries, truncated: dropped } : { entries };
}
