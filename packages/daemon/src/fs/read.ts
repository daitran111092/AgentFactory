import { open, stat } from 'node:fs/promises';
import type { FsReadResult } from '@af/shared';
import { AppError } from '../util/errors.ts';
import { resolveInside } from './guard.ts';

export const MAX_READ_BYTES = 1_048_576;
const SNIFF_BYTES = 8000;

export async function readFileView(root: string, rel: string, opts: { maxBytes?: number } = {}): Promise<FsReadResult> {
  const path = resolveInside(root, rel);
  const st = await stat(path);
  if (st.isDirectory()) throw new AppError(400, 'is a directory');
  // open() on a FIFO / device blocks a libuv thread until a writer shows up: only regular files are opened.
  if (!st.isFile()) throw new AppError(400, 'not a regular file');
  const max = opts.maxBytes ?? MAX_READ_BYTES;
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(Math.min(max, st.size));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const data = buf.subarray(0, bytesRead);
    if (data.subarray(0, SNIFF_BYTES).includes(0)) return { content: '', size: st.size, truncated: false, binary: true, mtimeMs: st.mtimeMs };
    const truncated = st.size > max;
    // ignoreBOM keeps U+FEFF in the text so a save writes the BOM back. Invalid UTF-8 ⇒ replacement chars: flagged `lossy`
    // (view-only) because saving would rewrite those bytes. A truncated read may cut a character in half: not flagged (already view-only).
    try {
      return { content: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data), size: st.size, truncated, binary: false, mtimeMs: st.mtimeMs };
    } catch {
      return { content: new TextDecoder('utf-8', { ignoreBOM: true }).decode(data), size: st.size, truncated, binary: false, mtimeMs: st.mtimeMs, ...(truncated ? {} : { lossy: true }) };
    }
  } finally { await fh.close(); }
}
