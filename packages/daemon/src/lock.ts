import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface LockInfo { pid: number; port: number }
export type LockResult = { ok: true; release: () => void } | { ok: false; pid: number; port: number };

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** Parsed lock file, or null when missing/corrupt. */
export function readLock(file: string): LockInfo | null {
  try {
    const cur = JSON.parse(readFileSync(file, 'utf8'));
    return typeof cur?.pid === 'number' && typeof cur?.port === 'number' ? { pid: cur.pid, port: cur.port } : null;
  } catch { return null; }
}

/** True when an Agent Factory daemon answers on this port: GET /api/state without a token → 401 {error:'Unauthorized'}. */
export async function isFactoryd(port: number, timeoutMs = 1000): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/state`, { signal: AbortSignal.timeout(timeoutMs) });
    if (res.status !== 401) return false;
    const body = await res.json().catch(() => null);
    return body?.error === 'Unauthorized';
  } catch { return false; }
}

const rawOf = (file: string) => { try { return readFileSync(file, 'utf8'); } catch { return null; } };

export async function acquireLock(dataDir: string, port: number): Promise<LockResult> {
  const file = join(dataDir, 'daemon.lock');
  let holder: LockInfo | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, JSON.stringify({ pid: process.pid, port }), { flag: 'wx' });
      return { ok: true, release: () => { try { unlinkSync(file); } catch { /* already gone */ } } };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    const raw = rawOf(file);
    holder = readLock(file);
    if (holder && alive(holder.pid) && (holder.pid === process.pid || await isFactoryd(holder.port))) {
      return { ok: false, pid: holder.pid, port: holder.port };
    }
    // Stale (dead pid, pid reused by another program, or corrupt): remove it unless someone replaced it meanwhile.
    if (rawOf(file) === raw) { try { unlinkSync(file); } catch { /* already gone */ } }
  }
  return { ok: false, pid: holder?.pid ?? 0, port: holder?.port ?? port };
}
