import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';
import { EventBus } from '../../src/events/bus.ts';
import { Broker } from '../../src/interactions/broker.ts';
import { PermissionService } from '../../src/interactions/permission.ts';
import { SessionManager } from '../../src/sessions/manager.ts';
import { WorldModel } from '../../src/world/model.ts';
import { WatcherPool } from '../../src/watch/watcher.ts';
import { buildServer } from '../../src/http/server.ts';
import { loadConfig } from '../../src/config.ts';
import { FakeRunner } from '../fake-runner.ts';

let app: FastifyInstance, repo: Repo, watcherPool: WatcherPool;
let deps: Parameters<typeof buildServer>[0];
let root: string;
let claudeProjectsDir: string;
// Ad-hoc tmp dirs a test creates beyond `root`/`claudeProjectsDir` — pushed here instead of
// cleaned inline, so a failed assertion mid-test still gets them removed in afterEach.
let extraRoots: string[];
const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };

/** Writes a minimal single-line Claude Code session transcript recording the given cwd. */
function writeTranscript(folder: string, cwd: string): void {
  mkdirSync(folder, { recursive: true });
  const line = JSON.stringify({ sessionId: 'sess-1', cwd, timestamp: new Date().toISOString() });
  writeFileSync(join(folder, 'sess-1.jsonl'), line + '\n');
}

beforeEach(async () => {
  repo = new Repo(openDb(':memory:'));
  const bus = new EventBus(repo);
  const broker = new Broker(repo, bus);
  const runner = new FakeRunner();
  const sessions = new SessionManager({ repo, bus, runner, onExit: (id) => broker.cancelForSession(id) });
  const permissions = new PermissionService({ repo, broker, onWaiting: (s, w) => sessions.setWaiting(s, w), agentRefOf: (s, t) => sessions.agentRefOf(s, t) });
  const world = new WorldModel({ bus, broker, repo });
  watcherPool = new WatcherPool({ world, repo });
  // Point the "suggested" scan at an isolated temp dir instead of the real ~/.claude/projects,
  // per review-focus: the suggested dir must be injectable so tests never touch the real one.
  claudeProjectsDir = mkdtempSync(join(tmpdir(), 'af-claude-projects-'));
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: claudeProjectsDir }), uiDir: null };
  deps = { cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool };
  app = await buildServer(deps);

  root = mkdtempSync(join(tmpdir(), 'af-http-'));
  mkdirSync(join(root, 'aidlc-docs'), { recursive: true });
  writeFileSync(join(root, 'aidlc-docs', 'aidlc-state.md'), '- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n');
  extraRoots = [];
});

afterEach(async () => {
  await watcherPool.stopAll();
  await app.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(claudeProjectsDir, { recursive: true, force: true });
  for (const r of extraRoots) rmSync(r, { recursive: true, force: true });
});

const call = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown, headers: Record<string, string> = H) =>
  app.inject({ method, url, payload: payload as any, headers });

describe('POST /api/projects/pick-folder', () => {
  const pickWith = async (pickFolder: () => Promise<string | null>) => {
    const a = await buildServer({ ...deps, pickFolder });
    try { return await a.inject({ method: 'POST', url: '/api/projects/pick-folder', headers: H }); } finally { await a.close(); }
  };

  it('returns the folder chosen in Finder', async () => {
    const res = await pickWith(async () => '/Users/x/demo');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ root: '/Users/x/demo' });
  });

  it('returns root null when the chooser is cancelled', async () => {
    expect((await pickWith(async () => null)).json()).toEqual({ root: null });
  });

  it('500s when the chooser cannot be opened', async () => {
    expect((await pickWith(async () => { throw new Error('no GUI'); })).statusCode).toBe(500);
  });
});

describe('POST /api/projects', () => {
  it('adds a new project and starts watching it', async () => {
    const res = await call('POST', '/api/projects', { root });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.root).toBe(root);
    expect(body.aidlc).toBe('v0.8');
    const list = (await call('GET', '/api/projects')).json();
    expect(list).toHaveLength(1);
  });

  it('rejects relative or empty root with 400', async () => {
    expect((await call('POST', '/api/projects', { root: '' })).statusCode).toBe(400);
    expect((await call('POST', '/api/projects', { root: 'relative/dir' })).statusCode).toBe(400);
  });

  it('rejects an absolute root that does not exist with 400', async () => {
    expect((await call('POST', '/api/projects', { root: join(root, 'nope') })).statusCode).toBe(400);
  });

  it('returns existing project with 200 when already added', async () => {
    await call('POST', '/api/projects', { root });
    const res2 = await call('POST', '/api/projects', { root });
    expect(res2.statusCode).toBe(200);
  });

  it('re-detects aidlc for an already-registered project on repeat POST, and starts its watcher', async () => {
    const bareRoot = mkdtempSync(join(tmpdir(), 'af-bare-'));
    extraRoots.push(bareRoot);
    const first = (await call('POST', '/api/projects', { root: bareRoot })).json();
    expect(first.aidlc).toBe('none');
    expect(watcherPool.size).toBe(0); // no adapter/watchPaths for aidlc: 'none'

    mkdirSync(join(bareRoot, 'aidlc-docs'), { recursive: true });
    writeFileSync(join(bareRoot, 'aidlc-docs', 'aidlc-state.md'), '- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n');
    const res2 = await call('POST', '/api/projects', { root: bareRoot });
    expect(res2.statusCode).toBe(200);
    expect(res2.json().aidlc).toBe('v0.8');
    expect(watcherPool.size).toBe(1);
  });

  it('re-adding a hidden project via POST makes it visible again', async () => {
    const p = (await call('POST', '/api/projects', { root })).json();
    await call('PATCH', `/api/projects/${p.id}`, { visible: false });
    expect(watcherPool.size).toBe(0);
    const res = await call('POST', '/api/projects', { root });
    expect(res.statusCode).toBe(200);
    expect(res.json().visible).toBe(true);
    expect(watcherPool.size).toBe(1);
  });
});

describe('GET /api/projects', () => {
  it('lists only visible projects', async () => {
    const p = (await call('POST', '/api/projects', { root })).json();
    await call('PATCH', `/api/projects/${p.id}`, { visible: false });
    expect((await call('GET', '/api/projects')).json()).toEqual([]);
  });
});

describe('PATCH /api/projects/:id', () => {
  it('toggles visible', async () => {
    const p = (await call('POST', '/api/projects', { root })).json();
    const res = await call('PATCH', `/api/projects/${p.id}`, { visible: false });
    expect(res.statusCode).toBe(200);
    expect(res.json().visible).toBe(false);
  });

  it('404 for an unknown project id', async () => {
    expect((await call('PATCH', '/api/projects/nope', { visible: false })).statusCode).toBe(404);
  });

  it('400 on a non-boolean visible', async () => {
    const p = (await call('POST', '/api/projects', { root })).json();
    expect((await call('PATCH', `/api/projects/${p.id}`, { visible: 'nope' })).statusCode).toBe(400);
  });

  it('400 on an empty or non-string name', async () => {
    const p = (await call('POST', '/api/projects', { root })).json();
    expect((await call('PATCH', `/api/projects/${p.id}`, { name: '' })).statusCode).toBe(400);
    expect((await call('PATCH', `/api/projects/${p.id}`, { name: '   ' })).statusCode).toBe(400);
    expect((await call('PATCH', `/api/projects/${p.id}`, { name: 123 })).statusCode).toBe(400);
  });

  it('hiding project stops watcher but keeps sessions', async () => {
    const p = (await call('POST', '/api/projects', { root })).json();
    await call('POST', '/api/sessions', { projectId: p.id, text: 'hi' });
    expect(watcherPool.size).toBe(1);
    await call('PATCH', `/api/projects/${p.id}`, { visible: false });
    // No dedicated GET /projects/:id/sessions route exists in M1 — same intent
    // (sessions survive hiding a project) verified by filtering the repo's session list.
    const sessions = repo.listSessions().filter((s) => s.projectId === p.id);
    expect(sessions).toHaveLength(1);
    expect(watcherPool.size).toBe(0);
  });
});

describe('GET /api/projects/suggested', () => {
  it('returns empty array when the claude projects dir is missing', async () => {
    rmSync(claudeProjectsDir, { recursive: true, force: true }); // dir itself absent, not just empty
    const res = await call('GET', '/api/projects/suggested');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it('returns empty array (not a 500) when the claude projects dir is a file', async () => {
    rmSync(claudeProjectsDir, { recursive: true, force: true });
    writeFileSync(claudeProjectsDir, 'not a directory');
    const res = await call('GET', '/api/projects/suggested');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it('falls back to dash-decoding only when a folder has no readable transcript, excluding already-added ones', async () => {
    // Dash-free tmp dir name so the fallback decode is exact and meaningful to assert on:
    // Claude Code's folder-name encoding ('/' -> '-') is inherently ambiguous for a root that
    // itself contains a dash, which is why the real (non-fallback) path below prefers the
    // transcript's cwd instead.
    const root2 = mkdtempSync(join(tmpdir(), 'afsuggest'));
    extraRoots.push(root2);
    mkdirSync(join(root2, 'aidlc-docs'), { recursive: true });
    writeFileSync(join(root2, 'aidlc-docs', 'aidlc-state.md'), '- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n');
    // Claude Code encodes a project's root path as a folder name, replacing '/' with '-'.
    const encoded = root2.replace(/\//g, '-');
    mkdirSync(join(claudeProjectsDir, encoded)); // no transcript inside -> fallback path
    const res = await call('GET', '/api/projects/suggested');
    const body = res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    const entry = body.find((e: any) => e.root === root2);
    expect(entry).toMatchObject({ aidlc: 'v0.8', exists: true });

    // Once added, it must be excluded from the suggestions.
    await call('POST', '/api/projects', { root: root2 });
    const res2 = await call('GET', '/api/projects/suggested');
    expect(res2.json().find((e: any) => e.root === root2)).toBeUndefined();
  });

  it('resolves the real root from a transcript cwd, not the lossy dash-decoded folder name', async () => {
    // realRoot's basename ('af-real-project-xxxxxx') contains literal dashes, like almost
    // every real project directory name — so naively decoding '-' back to '/' would NOT
    // reproduce it. This is exactly the case IMPORTANT-1 flagged.
    const realRoot = mkdtempSync(join(tmpdir(), 'af-real-project-'));
    extraRoots.push(realRoot);
    mkdirSync(join(realRoot, 'aidlc-docs'), { recursive: true });
    writeFileSync(join(realRoot, 'aidlc-docs', 'aidlc-state.md'), '- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n');

    const folderName = realRoot.replace(/\//g, '-'); // Claude Code's own (lossy) folder naming
    writeTranscript(join(claudeProjectsDir, folderName), realRoot);

    const naiveDecoded = '/' + folderName.replace(/^-/, '').replace(/-/g, '/');
    expect(naiveDecoded).not.toBe(realRoot); // sanity: this folder name really is ambiguous

    const res = await call('GET', '/api/projects/suggested');
    const body = res.json();
    const entry = body.find((e: any) => e.root === realRoot);
    expect(entry).toMatchObject({ aidlc: 'v0.8', exists: true });
    expect(body.find((e: any) => e.root === naiveDecoded)).toBeUndefined();
  });
});

describe('I5: hidden projects stay re-addable from suggestions', () => {
  it('lists a hidden project (marked hidden:true) and re-adding it un-hides it', async () => {
    const p = (await call('POST', '/api/projects', { root })).json();
    writeTranscript(join(claudeProjectsDir, root.replace(/\//g, '-')), root);
    expect((await call('GET', '/api/projects/suggested')).json().find((e: any) => e.root === root)).toBeUndefined();

    await call('PATCH', `/api/projects/${p.id}`, { visible: false });
    const entry = (await call('GET', '/api/projects/suggested')).json().find((e: any) => e.root === root);
    expect(entry).toMatchObject({ root, aidlc: 'v0.8', exists: true, hidden: true });

    const back = await call('POST', '/api/projects', { root });
    expect(back.json()).toMatchObject({ id: p.id, visible: true });
    expect((await call('GET', '/api/projects/suggested')).json().find((e: any) => e.root === root)).toBeUndefined();
  });

  it('also lists a hidden project whose root has no ~/.claude/projects folder (added by typed path)', async () => {
    const p = (await call('POST', '/api/projects', { root })).json();
    await call('PATCH', `/api/projects/${p.id}`, { visible: false });
    const entry = (await call('GET', '/api/projects/suggested')).json().find((e: any) => e.root === root);
    expect(entry).toMatchObject({ root, hidden: true, exists: true });
  });
});

describe('GET /api/projects/:id/slices', () => {
  it('returns slices for a project after the initial parse done synchronously in POST', async () => {
    const p = (await call('POST', '/api/projects', { root })).json();
    const res = await call('GET', `/api/projects/${p.id}/slices`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toHaveLength(1);
    expect(body[0].localId).toBe('SLICE-main');
  });

  it('404 for an unknown project id', async () => {
    expect((await call('GET', '/api/projects/nope/slices')).statusCode).toBe(404);
  });
});

describe('security', () => {
  it('rejects unauthenticated requests to every new route', async () => {
    const noAuth = { host: H.host };
    expect((await call('GET', '/api/projects', undefined, noAuth)).statusCode).toBe(401);
    expect((await call('POST', '/api/projects', { root }, noAuth)).statusCode).toBe(401);
    expect((await call('GET', '/api/projects/suggested', undefined, noAuth)).statusCode).toBe(401);
    const p = (await call('POST', '/api/projects', { root })).json();
    expect((await call('PATCH', `/api/projects/${p.id}`, { visible: false }, noAuth)).statusCode).toBe(401);
    expect((await call('GET', `/api/projects/${p.id}/slices`, undefined, noAuth)).statusCode).toBe(401);
  });
});
