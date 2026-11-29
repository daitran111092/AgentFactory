import chokidar, { type FSWatcher } from 'chokidar';
import { dirname, sep } from 'node:path';
import { resolveAdapter } from '../adapters/registry.ts';
import type { WorldModel } from '../world/model.ts';
import type { Repo } from '../store/repo.ts';

/** Hard cap on simultaneously-watched projects (fs watch handles are a scarce OS resource). */
export const MAX_VISIBLE_PROJECTS = 20;

/** Bursts of fs events within this window are coalesced into a single refreshProject call. */
const DEBOUNCE_MS = 500;

interface WatcherDeps { world: WorldModel }

/**
 * Watches one project's aidlc paths and asks the WorldModel to re-parse it,
 * debounced so a burst of writes (editors, git checkouts) triggers one refresh.
 */
export class ProjectWatcher {
  private fsw: FSWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(readonly projectId: string, private paths: string[], private deps: WatcherDeps) {}

  async start(): Promise<void> {
    // Watch the paths' common parent (the project root) filtered down to the adapter's paths,
    // not the paths themselves: chokidar stops reporting anything for a watched dir once it is
    // deleted, so a branch switch that removes and recreates aidlc-docs/ would silently freeze
    // the project (I1). The parent survives, sees the dir come back, and resumes descending.
    const base = commonDir(this.paths.map((p) => dirname(p)));
    const wanted = this.paths;
    const ignored = (p: string) => !(p === base
      || wanted.some((w) => p === w || p.startsWith(w + sep) || w.startsWith(p + sep)));
    const fsw = chokidar.watch(base, { ignoreInitial: true, awaitWriteFinish: false, ignored });
    this.fsw = fsw;
    const kick = () => {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        // Debounced refresh runs detached from any caller; a DB error here must not
        // become an unhandled rejection that can crash the daemon process.
        this.deps.world.refreshProject(this.projectId).catch((err) => {
          console.error(`[watcher] refreshProject failed for project ${this.projectId}:`, err);
        });
      }, DEBOUNCE_MS);
    };
    fsw.on('all', kick);
    // Wait for the initial scan to finish before returning: chokidar's watch
    // registration is asynchronous, so an fs change (e.g. the watched dir
    // being deleted) racing ahead of it can otherwise go unobserved.
    await new Promise<void>((resolve, reject) => {
      fsw.once('ready', () => resolve());
      fsw.once('error', reject);
    });
    await this.deps.world.refreshProject(this.projectId); // initial pass so state is fresh as soon as the watcher starts
  }

  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.fsw?.close();
    this.fsw = null;
  }
}

function commonDir(dirs: string[]): string {
  let acc = dirs[0] ?? sep;
  for (const d of dirs.slice(1)) while (!(d === acc || d.startsWith(acc.endsWith(sep) ? acc : acc + sep))) acc = dirname(acc);
  return acc;
}

interface PoolDeps { world: WorldModel; repo: Repo }

/**
 * Keeps one ProjectWatcher per visible project in sync with the repo: starts
 * watchers for newly-visible projects, stops them for hidden/removed ones.
 */
interface WatchedEntry { watcher: ProjectWatcher; aidlc: 'v0.8' | 'v1' }

export class WatcherPool {
  private map = new Map<string, WatchedEntry>();

  constructor(private deps: PoolDeps) {}

  get size(): number { return this.map.size; }

  async syncFromRepo(): Promise<void> {
    const all = this.deps.repo.listVisibleProjects();
    if (all.length > MAX_VISIBLE_PROJECTS) {
      console.warn(`[watcher] ${all.length} visible projects exceeds cap of ${MAX_VISIBLE_PROJECTS}; only watching the first ${MAX_VISIBLE_PROJECTS}`);
    }
    const visible = all.slice(0, MAX_VISIBLE_PROJECTS);
    const wanted = new Map(visible.map((p) => [p.id, p] as const));

    // Stop watchers for projects no longer wanted (hidden, removed, or beyond the cap),
    // and also for projects whose aidlc version changed while staying visible: the
    // existing watcher was built from the OLD adapter's watchPaths() and would keep
    // watching stale paths (or the wrong ones) if left in place. Dropping the entry
    // here lets the loop below rebuild it from the current adapter.
    for (const [id, entry] of this.map) {
      const p = wanted.get(id);
      if (!p || p.aidlc !== entry.aidlc) {
        await entry.watcher.stop();
        this.map.delete(id);
        // No longer watched at all (hidden, removed, over the cap): nothing could ever close its
        // gates, so expire them now; they re-raise when the project is shown again (M6).
        if (!p) this.deps.world.suspendProject(id);
      }
    }

    // Start watchers for newly-visible (or just-rebuilt) projects.
    for (const p of visible) {
      if (this.map.has(p.id)) continue;
      if (p.aidlc === 'none') continue;
      const adapter = resolveAdapter(p.aidlc);
      const w = new ProjectWatcher(p.id, adapter.watchPaths(p.root), { world: this.deps.world });
      // Only pool a watcher that actually started, so a failed one is retried on the next sync;
      // and one project's failure must not abort the others (or daemon boot).
      try {
        await w.start();
        this.map.set(p.id, { watcher: w, aidlc: p.aidlc });
      } catch (err) {
        console.error(`[watcher] failed to start watcher for project ${p.id} (${p.root}):`, err);
        await w.stop().catch(() => {});
      }
    }
  }

  async refreshOne(projectId: string): Promise<void> {
    await this.deps.world.refreshProject(projectId);
  }

  async stopAll(): Promise<void> {
    for (const { watcher } of this.map.values()) await watcher.stop();
    this.map.clear();
  }
}
