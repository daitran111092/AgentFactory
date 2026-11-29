import { chmod, open, rename, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { FsWriteResult } from '@af/shared';
import { AppError } from '../util/errors.ts';
import { resolveInside } from './guard.ts';

export const MAX_WRITE_BYTES = 5 * 1024 * 1024;

/** Replaces an existing regular file under `root` (a realpath from assertRoot) with UTF-8 `content`, atomically (temp file in the
 *  same dir + rename, original mode kept). Never creates files. `baseMtimeMs` = mtime the caller last saw (null = overwrite anyway);
 *  a different on-disk mtime is a 409 carrying the current one. */
export async function writeFile(root: string, rel: string, content: string, baseMtimeMs: number | null): Promise<FsWriteResult> {
  const data = Buffer.from(content, 'utf8');
  if (data.length > MAX_WRITE_BYTES) throw new AppError(413, 'content too large');
  const path = resolveInside(root, rel);
  const st = await stat(path);
  if (st.isDirectory()) throw new AppError(400, 'is a directory');
  if (!st.isFile()) throw new AppError(400, 'not a regular file');
  if (baseMtimeMs !== null && baseMtimeMs !== st.mtimeMs) throw new AppError(409, 'conflict', { mtimeMs: st.mtimeMs });
  const tmp = join(dirname(path), `.${basename(path)}.af-tmp-${randomBytes(6).toString('hex')}`);
  try {
    const fh = await open(tmp, 'wx', st.mode & 0o7777);
    try { await fh.writeFile(data); await fh.sync(); } finally { await fh.close(); }
    await chmod(tmp, st.mode & 0o7777); // open() applies the umask
    await rename(tmp, path);
  } catch (e) {
    await unlink(tmp).catch(() => undefined);
    throw e;
  }
  const after = await stat(path);
  return { mtimeMs: after.mtimeMs, size: after.size };
}
