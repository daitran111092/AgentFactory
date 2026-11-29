import { describe, it, expect, afterEach } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { acquireLock, isFactoryd, readLock } from '../src/lock.ts';
import { tmpDir } from './helpers.ts';

const cleanups: (() => void)[] = [];
afterEach(() => { cleanups.splice(0).forEach((f) => f()); });

function sleeper(): ChildProcess {
  const c = spawn('sleep', ['5'], { stdio: 'ignore' });
  cleanups.push(() => c.kill());
  return c;
}
async function factorydLike(): Promise<number> {
  const srv: Server = createServer((req, res) => {
    if (req.url === '/api/state') { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'Unauthorized' })); return; }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  cleanups.push(() => srv.close());
  return (srv.address() as AddressInfo).port;
}

describe('acquireLock', () => {
  it('allows one holder at a time and replaces stale locks', async () => {
    const d = tmpDir();
    const a = await acquireLock(d, 4870);
    expect(a.ok).toBe(true);
    expect(await acquireLock(d, 4870)).toEqual({ ok: false, pid: process.pid, port: 4870 });
    if (a.ok) a.release();
    const b = await acquireLock(d, 4871);
    expect(b.ok).toBe(true);
    if (b.ok) b.release();
    writeFileSync(join(d, 'daemon.lock'), JSON.stringify({ pid: 999999, port: 1 }));
    expect((await acquireLock(d, 4870)).ok).toBe(true);
  });

  it('takes over a lock whose live pid is not an Agent Factory daemon', async () => {
    const d = tmpDir();
    const other = sleeper();
    writeFileSync(join(d, 'daemon.lock'), JSON.stringify({ pid: other.pid, port: 1 }));
    const r = await acquireLock(d, 4870);
    expect(r.ok).toBe(true);
    expect(readLock(join(d, 'daemon.lock'))).toEqual({ pid: process.pid, port: 4870 });
  });

  it('does not take over a lock held by a live daemon that answers like factoryd', async () => {
    const d = tmpDir();
    const other = sleeper();
    const port = await factorydLike();
    writeFileSync(join(d, 'daemon.lock'), JSON.stringify({ pid: other.pid, port }));
    expect(await acquireLock(d, 4870)).toEqual({ ok: false, pid: other.pid, port });
  });

  it('treats a corrupt lock file as stale', async () => {
    const d = tmpDir();
    writeFileSync(join(d, 'daemon.lock'), '{not json');
    expect(readLock(join(d, 'daemon.lock'))).toBeNull();
    expect((await acquireLock(d, 4870)).ok).toBe(true);
  });

  it('concurrent acquires: exactly one wins', async () => {
    const d = tmpDir();
    const rs = await Promise.all([acquireLock(d, 4870), acquireLock(d, 4870)]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
  });

  it('isFactoryd only accepts a 401 {error:"Unauthorized"} answer', async () => {
    expect(await isFactoryd(await factorydLike())).toBe(true);
    const plain = createServer((_q, res) => { res.writeHead(200); res.end('hi'); });
    await new Promise<void>((r) => plain.listen(0, '127.0.0.1', r));
    cleanups.push(() => plain.close());
    expect(await isFactoryd((plain.address() as AddressInfo).port)).toBe(false);
    expect(await isFactoryd(1)).toBe(false);
  });
});

describe('acquireLock stale pid', () => {
  it('takes over a lock naming a dead pid', async () => {
    const d = tmpDir();
    writeFileSync(join(d, 'daemon.lock'), JSON.stringify({ pid: 2147483646, port: 4870 }));
    expect((await acquireLock(d, 4870)).ok).toBe(true);
    expect(readLock(join(d, 'daemon.lock'))).toEqual({ pid: process.pid, port: 4870 });
  });
});
