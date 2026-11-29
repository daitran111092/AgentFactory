import chokidar, { type FSWatcher } from 'chokidar';
import { basename, dirname } from 'node:path';
import type { FsClientFrame, FsServerFrame } from '@af/shared';
import { assertRoot, resolveInside } from './guard.ts';

type Item = FsServerFrame['changed'][number];
interface Entry { fsw: FSWatcher }

/** Watches exactly what the UI shows. Each dir is watched at depth 0; a file is watched through its parent dir
 *  (filtered by basename) so atomic rename-over-write keeps being reported. Events are debounced and de-duplicated. */
export class FsWatchSet {
  private watchers = new Map<string, Entry>();
  private pending = new Map<string, Item>();
  private timer: NodeJS.Timeout | null = null;
  private closed = false;
  private chain: Promise<void> = Promise.resolve();

  private firstAt = 0;
  private watchFn: typeof chokidar.watch;
  private readyTimeoutMs: number;
  private maxWaitMs: number;

  constructor(
    private onChange: (c: FsServerFrame['changed']) => void,
    private debounceMs = 250,
    opts: { watch?: typeof chokidar.watch; readyTimeoutMs?: number; maxWaitMs?: number } = {},
  ) {
    this.watchFn = opts.watch ?? chokidar.watch;
    this.readyTimeoutMs = opts.readyTimeoutMs ?? 5000;
    this.maxWaitMs = opts.maxWaitMs ?? 1000;
  }

  /** Replaces the whole watch list; watchers still wanted are kept, the rest closed. Invalid entries are skipped silently. */
  set(spec: FsClientFrame['watch'], bases: string[]): Promise<void> {
    const run = this.chain.then(() => this.apply(spec, bases));
    this.chain = run.catch(() => undefined);
    return run;
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending.clear();
    await this.chain;
    await Promise.all([...this.watchers.values()].map((w) => w.fsw.close().catch(() => undefined)));
    this.watchers.clear();
  }

  private async apply(spec: FsClientFrame['watch'], bases: string[]): Promise<void> {
    const wanted = new Map<string, () => Promise<Entry>>();
    for (const s of Array.isArray(spec) ? spec : []) {
      if (!s || typeof s.root !== 'string') continue;
      let real: string;
      try { real = assertRoot(s.root, bases); } catch { continue; }
      for (const rel of Array.isArray(s.dirs) ? s.dirs : []) {
        if (typeof rel !== 'string') continue;
        let abs: string;
        try { abs = resolveInside(real, rel); } catch { continue; }
        wanted.set(`${s.root}\0d\0${rel}`, () => this.start(abs, 0, s.root, rel, 'dir', null));
      }
      for (const rel of Array.isArray(s.files) ? s.files : []) {
        if (typeof rel !== 'string' || !rel) continue;
        let parent: string;
        try { parent = resolveInside(real, dirname(rel)); } catch { continue; }
        wanted.set(`${s.root}\0f\0${rel}`, () => this.start(parent, 0, s.root, rel, 'file', basename(rel)));
      }
    }
    for (const [key, w] of this.watchers) {
      if (!wanted.has(key)) { this.watchers.delete(key); await w.fsw.close().catch(() => undefined); }
    }
    const fresh = [...wanted].filter(([key]) => !this.watchers.has(key));
    const started = await Promise.allSettled(fresh.map(([, make]) => make()));
    fresh.forEach(([key], i) => {
      const r = started[i]!;
      if (r.status !== 'fulfilled') return; // failed watcher: already closed, skipped
      if (this.closed) void r.value.fsw.close().catch(() => undefined);
      else this.watchers.set(key, r.value);
    });
  }

  private async start(abs: string, depth: number, root: string, path: string, kind: 'dir' | 'file', only: string | null): Promise<Entry> {
    const fsw = this.watchFn(abs, { depth, ignoreInitial: true, awaitWriteFinish: false });
    fsw.on('all', (_ev, p) => {
      if (only !== null && basename(p) !== only) return;
      this.push({ root, path, kind });
    });
    // Settle on the first of ready | error | timeout so a broken watcher can never hang set()/close().
    let timer: NodeJS.Timeout | undefined;
    const ok = await new Promise<boolean>((res) => {
      fsw.once('ready', () => res(true));
      fsw.on('error', () => res(false));
      timer = setTimeout(() => res(false), this.readyTimeoutMs);
    });
    clearTimeout(timer);
    if (!ok) { await fsw.close().catch(() => undefined); throw new Error('watch failed'); }
    return { fsw };
  }

  private push(item: Item): void {
    if (this.closed) return;
    this.pending.set(`${item.root}\0${item.kind}\0${item.path}`, item);
    const now = Date.now();
    if (this.timer) clearTimeout(this.timer); // trailing debounce: a burst yields one batch after it settles
    else this.firstAt = now;
    // Max-wait: a constantly-written path must still flush, so cap the delay measured from the first pending event.
    const delay = Math.max(0, Math.min(this.debounceMs, this.firstAt + this.maxWaitMs - now));
    this.timer = setTimeout(() => {
      this.timer = null;
      const out = [...this.pending.values()];
      this.pending.clear();
      if (out.length && !this.closed) this.onChange(out);
    }, delay);
  }
}
