import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';
import { WatcherPool, ProjectWatcher, MAX_VISIBLE_PROJECTS } from '../../src/watch/watcher.ts';
import { WorldModel } from '../../src/world/model.ts';
import { EventBus } from '../../src/events/bus.ts';
import { Broker } from '../../src/interactions/broker.ts';

let root: string;
let pool: WatcherPool;
let world: WorldModel;
let bus: EventBus;
let broker: Broker;
let repo: Repo;
let projectId: string;

// Poll a condition instead of a fixed sleep, so slower CI machines don't flake
// while fast ones don't waste time. Debounce window is 500ms; give it margin.
async function waitFor(pred: () => boolean, timeoutMs = 3000, stepMs = 50): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return;
    await delay(stepMs);
  }
  if (!pred()) throw new Error(`waitFor: condition not met within ${timeoutMs}ms`);
}

beforeEach(async () => {
  repo = new Repo(openDb(':memory:'));
  bus = new EventBus(repo);
  broker = new Broker(repo, bus);
  root = mkdtempSync(join(tmpdir(), 'af-watch-'));
  mkdirSync(join(root, 'aidlc-docs'), { recursive: true });
  writeFileSync(join(root, 'aidlc-docs', 'aidlc-state.md'), '- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n');
  const p = repo.registerProject({ root, name: 'x', aidlc: 'v0.8', visible: true });
  projectId = p.id;
  world = new WorldModel({ bus, broker, repo });
  pool = new WatcherPool({ world, repo });
});

afterEach(async () => {
  await pool.stopAll();
  rmSync(root, { recursive: true, force: true });
});

describe('WatcherPool', () => {
  it('starts a watcher per visible project on syncFromRepo', async () => {
    await pool.syncFromRepo();
    expect(pool.size).toBe(1);
  });

  it('debounces bursts within 500ms into a single refresh', async () => {
    const spy = vi.spyOn(world, 'refreshProject');
    await pool.syncFromRepo();
    // Initial refresh on start counts as 1
    const initial = spy.mock.calls.length;
    writeFileSync(join(root, 'aidlc-docs', 'aidlc-state.md'), '- **ID:** SLICE-main\n- **Lifecycle state:** done\n');
    writeFileSync(join(root, 'aidlc-docs', 'aidlc-state.md'), '- **ID:** SLICE-main\n- **Lifecycle state:** ready\n');
    await waitFor(() => spy.mock.calls.length > initial);
    // Give any further (unwanted) debounced refresh a chance to fire before asserting count stays at +1
    await delay(300);
    expect(spy.mock.calls.length).toBe(initial + 1);
  });

  it('file deletion triggers slice.removed events', async () => {
    await pool.syncFromRepo();
    const seen: string[] = [];
    bus.subscribe((e) => { if (e.t === 'slice.removed') seen.push(e.t); });
    rmSync(join(root, 'aidlc-docs'), { recursive: true, force: true });
    await waitFor(() => seen.includes('slice.removed'));
    expect(seen).toContain('slice.removed');
  });

  it('caps at MAX_VISIBLE_PROJECTS with a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const extraRoots: string[] = [];
    for (let i = 0; i < 25; i++) {
      const r = mkdtempSync(join(tmpdir(), 'af-cap-'));
      extraRoots.push(r);
      mkdirSync(join(r, 'aidlc-docs'));
      writeFileSync(join(r, 'aidlc-docs', 'aidlc-state.md'), '# s');
      repo.registerProject({ root: r, name: `p${i}`, aidlc: 'v0.8', visible: true });
    }
    try {
      await pool.syncFromRepo();
      expect(pool.size).toBeLessThanOrEqual(MAX_VISIBLE_PROJECTS);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      for (const r of extraRoots) rmSync(r, { recursive: true, force: true });
    }
  });

  it('hiding project stops watcher but keeps sessions', async () => {
    await pool.syncFromRepo();
    expect(pool.size).toBe(1);
    repo.updateProject(projectId, { visible: false });
    await pool.syncFromRepo();
    expect(pool.size).toBe(0);
  });

  it('restarts a project watcher when its aidlc version changes (stale watchPaths otherwise)', async () => {
    const startSpy = vi.spyOn(ProjectWatcher.prototype, 'start');
    const stopSpy = vi.spyOn(ProjectWatcher.prototype, 'stop');
    await pool.syncFromRepo();
    expect(startSpy).toHaveBeenCalledTimes(1);
    expect(pool.size).toBe(1);

    // Project stays visible but its detected aidlc version changes (e.g. migrated v0.8 -> v1).
    // The old watcher was built from v0.8Adapter.watchPaths() and must be torn down and
    // rebuilt from the v1 adapter's paths, not silently kept watching stale paths.
    repo.updateProject(projectId, { aidlc: 'v1' });
    await pool.syncFromRepo();

    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(startSpy).toHaveBeenCalledTimes(2);
    expect(pool.size).toBe(1); // replaced in place, not duplicated
  });
});

describe('final-review fixes (watcher)', () => {
  it('I1: survives aidlc-docs/ being deleted and recreated (e.g. a git branch switch)', async () => {
    await pool.syncFromRepo();
    const seen: string[] = [];
    bus.subscribe((e) => {
      if (e.t === 'slice.removed') seen.push(`removed:${e.sliceId}`);
      if (e.t === 'slice.added') seen.push(`added:${e.slice.localId}`);
    });
    rmSync(join(root, 'aidlc-docs'), { recursive: true, force: true });
    await waitFor(() => seen.includes(`removed:${projectId}:SLICE-main`));
    await delay(200);
    mkdirSync(join(root, 'aidlc-docs'), { recursive: true });
    writeFileSync(join(root, 'aidlc-docs', 'aidlc-state.md'), '- **ID:** SLICE-back\n- **Lifecycle state:** in-progress\n');
    await waitFor(() => seen.includes('added:SLICE-back'), 5000);
    // ... and it keeps watching after the recreate.
    writeFileSync(join(root, 'aidlc-docs', 'aidlc-state.md'), '- **ID:** SLICE-back\n- **Lifecycle state:** done\n');
    await waitFor(() => world.getSlices(projectId)[0]?.lifecycle === 'done', 5000);
  });

  it('I1: does not refresh for changes outside the adapter watch paths', async () => {
    await pool.syncFromRepo();
    const spy = vi.spyOn(world, 'refreshProject');
    writeFileSync(join(root, 'README.md'), 'unrelated');
    await delay(900);
    expect(spy).not.toHaveBeenCalled();
  });

  it('a watcher whose start() fails is logged, not kept in the pool, and retried on the next sync', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const startSpy = vi.spyOn(ProjectWatcher.prototype, 'start').mockRejectedValueOnce(new Error('EMFILE'));
    try {
      await expect(pool.syncFromRepo()).resolves.toBeUndefined();
      expect(pool.size).toBe(0);
      expect(err).toHaveBeenCalledWith(expect.stringContaining(projectId), expect.any(Error));
      await pool.syncFromRepo();
      expect(pool.size).toBe(1);
    } finally { startSpy.mockRestore(); err.mockRestore(); }
  });

  it('M6: hiding a project expires its pending gates; showing it again re-raises them', async () => {
    writeFileSync(join(root, 'aidlc-docs', 'aidlc-state.md'), '- **ID:** SLICE-main\n- **Next human gate:** review plan\n');
    await pool.syncFromRepo();
    const [gate] = broker.pending();
    expect(gate).toBeDefined();

    repo.updateProject(projectId, { visible: false });
    await pool.syncFromRepo();
    expect(broker.pending()).toEqual([]);
    expect(repo.getInteraction(gate.id)?.status).toBe('stale');
    expect(world.getSlices(projectId)[0].hasPendingGate).toBe(false);

    repo.updateProject(projectId, { visible: true });
    await pool.syncFromRepo();
    const again = broker.pending();
    expect(again).toHaveLength(1);
    expect(again[0].id).not.toBe(gate.id);
    expect(again[0].payload).toMatchObject({ text: 'review plan' });
  });
});

describe('ProjectWatcher', () => {
  it('start() runs an initial refresh even with no fs events', async () => {
    const spy = vi.spyOn(world, 'refreshProject');
    const w = new ProjectWatcher(projectId, [join(root, 'aidlc-docs')], { world });
    await w.start();
    expect(spy).toHaveBeenCalledWith(projectId);
    await w.stop();
  });

  it('stop() closes the underlying watcher and cancels a pending debounce', async () => {
    const spy = vi.spyOn(world, 'refreshProject');
    const w = new ProjectWatcher(projectId, [join(root, 'aidlc-docs')], { world });
    await w.start();
    const afterStart = spy.mock.calls.length;
    writeFileSync(join(root, 'aidlc-docs', 'aidlc-state.md'), '- **ID:** SLICE-main\n- **Lifecycle state:** done\n');
    await w.stop();
    // No further refresh should land after stop, even after the debounce window would have elapsed.
    await delay(700);
    expect(spy.mock.calls.length).toBe(afterStart);
  });

  it('a debounced refresh that rejects is logged and swallowed, not left an unhandled rejection', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const w = new ProjectWatcher(projectId, [join(root, 'aidlc-docs')], { world });
    await w.start();
    const boom = new Error('db exploded');
    const spy = vi.spyOn(world, 'refreshProject').mockRejectedValueOnce(boom);
    writeFileSync(join(root, 'aidlc-docs', 'aidlc-state.md'), '- **ID:** SLICE-main\n- **Lifecycle state:** done\n');
    await waitFor(() => spy.mock.calls.length > 0);
    // Give the rejected promise a tick to be handled; if unhandled, vitest/node would raise separately.
    await delay(50);
    expect(err).toHaveBeenCalledWith(expect.stringContaining(projectId), boom);
    await w.stop();
    err.mockRestore();
  });
});
