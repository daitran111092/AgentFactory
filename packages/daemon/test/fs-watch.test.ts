import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import chokidar from 'chokidar';
import { FsWatchSet } from '../src/fs/watch.ts';

type Items = { root: string; path: string; kind: string }[];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('FsWatchSet', () => {
  let dir: string;
  let calls: Items[];
  let w: FsWatchSet;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'af-fswatch-')));
    calls = [];
    w = new FsWatchSet((c) => calls.push(c as Items), 100);
  });
  afterEach(async () => { await w.close(); rmSync(dir, { recursive: true, force: true }); });

  it('reports a new file in a watched dir', async () => {
    await w.set([{ root: dir, dirs: [''], files: [] }], [dir]);
    writeFileSync(join(dir, 'new.txt'), 'x');
    await wait(800);
    expect(calls.flat()).toContainEqual({ root: dir, path: '', kind: 'dir' });
  });

  it('coalesces a burst of writes to one change', async () => {
    writeFileSync(join(dir, 'a.json'), '0');
    await w.set([{ root: dir, dirs: [], files: ['a.json'] }], [dir]);
    for (let i = 1; i <= 5; i++) { writeFileSync(join(dir, 'a.json'), String(i)); await wait(10); }
    await wait(800);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual([{ root: dir, path: 'a.json', kind: 'file' }]);
  });

  it('survives atomic rename-over-write', async () => {
    writeFileSync(join(dir, 'a.json'), '0');
    await w.set([{ root: dir, dirs: [], files: ['a.json'] }], [dir]);
    for (const n of [1, 2]) {
      calls.length = 0;
      writeFileSync(join(dir, 'a.json.tmp'), String(n));
      renameSync(join(dir, 'a.json.tmp'), join(dir, 'a.json'));
      await wait(800);
      expect(calls.flat()).toContainEqual({ root: dir, path: 'a.json', kind: 'file' });
    }
  });

  it('set([]) stops events and close does not hang', async () => {
    writeFileSync(join(dir, 'a.json'), '0');
    await w.set([{ root: dir, dirs: [], files: ['a.json'] }], [dir]);
    await w.set([], [dir]);
    writeFileSync(join(dir, 'a.json'), '1');
    await wait(500);
    expect(calls).toHaveLength(0);
    await w.close();
  });

  it('ignores a root outside the bases without throwing', async () => {
    const other = realpathSync(mkdtempSync(join(tmpdir(), 'af-fswatch-o-')));
    try {
      await expect(w.set([{ root: other, dirs: [''], files: [] }], [dir])).resolves.toBeUndefined();
      writeFileSync(join(other, 'x'), '1');
      await wait(500);
      expect(calls).toHaveLength(0);
    } finally { rmSync(other, { recursive: true, force: true }); }
  });

  it('flushes during a continuous stream of writes (max-wait)', async () => {
    writeFileSync(join(dir, 'log.txt'), '0');
    await w.set([{ root: dir, dirs: [], files: ['log.txt'] }], [dir]);
    let firstAt = 0;
    const t0 = Date.now();
    const origCalls = calls;
    const timer = setInterval(() => {
      writeFileSync(join(dir, 'log.txt'), String(Date.now()));
      if (!firstAt && origCalls.length) firstAt = Date.now() - t0;
    }, 100);
    await wait(2200);
    clearInterval(timer);
    expect(firstAt).toBeGreaterThan(0);
    expect(firstAt).toBeLessThan(2000);
  });

  it('a failing watcher does not hang set/close and siblings still work', async () => {
    const bad = join(dir, 'bad');
    const good = join(dir, 'good');
    mkdirSync(bad); mkdirSync(good);
    const watch = ((p: string, o: object) => {
      if (p === bad) {
        const e = new EventEmitter() as EventEmitter & { close: () => Promise<void> };
        e.close = async () => undefined;
        setTimeout(() => e.emit('error', new Error('boom')), 10);
        return e;
      }
      return chokidar.watch(p, o);
    }) as unknown as typeof chokidar.watch;
    const w2 = new FsWatchSet((c) => calls.push(c as Items), 100, { watch, readyTimeoutMs: 1000 });
    try {
      await w2.set([{ root: dir, dirs: ['bad', 'good'], files: [] }], [dir]);
      writeFileSync(join(good, 'x'), '1');
      await wait(800);
      expect(calls.flat()).toContainEqual({ root: dir, path: 'good', kind: 'dir' });
    } finally { await w2.close(); }
  });

  it('a watcher that never becomes ready times out instead of hanging', async () => {
    const watch = (() => Object.assign(new EventEmitter(), { close: async () => undefined })) as unknown as typeof chokidar.watch;
    const w3 = new FsWatchSet(() => undefined, 100, { watch, readyTimeoutMs: 200 });
    await w3.set([{ root: dir, dirs: [''], files: [] }], [dir]);
    await w3.close();
  });
});
