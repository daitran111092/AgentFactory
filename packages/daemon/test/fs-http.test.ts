import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { mkdirSync, writeFileSync, rmSync, realpathSync, symlinkSync, readFileSync, statSync, chmodSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { vi } from 'vitest';
import { join } from 'node:path';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { EventBus } from '../src/events/bus.ts';
import { Broker } from '../src/interactions/broker.ts';
import { PermissionService } from '../src/interactions/permission.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { buildServer } from '../src/http/server.ts';
import { loadConfig } from '../src/config.ts';
import { WorldModel } from '../src/world/model.ts';
import { WatcherPool } from '../src/watch/watcher.ts';
import { FakeRunner } from './fake-runner.ts';
import { tmpDir } from './helpers.ts';

const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };
let app: FastifyInstance, watcherPool: WatcherPool, projectRoot: string, repo: Repo;

beforeEach(async () => {
  repo = new Repo(openDb(':memory:')); const bus = new EventBus(repo); const broker = new Broker(repo, bus);
  const sessions = new SessionManager({ repo, bus, runner: new FakeRunner() });
  const permissions = new PermissionService({ repo, broker, onWaiting: () => {}, agentRefOf: () => 'main' });
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir() }), uiDir: null };
  const world = new WorldModel({ bus, broker, repo });
  watcherPool = new WatcherPool({ world, repo });
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool });
  projectRoot = realpathSync(tmpDir('af-fs-'));
  mkdirSync(join(projectRoot, '.claude'));
  writeFileSync(join(projectRoot, '.claude', 'settings.local.json'), '{}');
  writeFileSync(join(projectRoot, 'ghi chú #1?.md'), 'xin chào');
});
afterEach(async () => { await watcherPool.stopAll(); await app.close(); });

const get = (url: string) => app.inject({ method: 'GET', url, headers: H });
const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
const register = async () => (await app.inject({ method: 'POST', url: '/api/projects', headers: H, payload: { root: projectRoot } })).json();

describe('fs routes', () => {
  it('requires the token', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/fs/roots?session=x', headers: { host: H.host } })).statusCode).toBe(401);
  });

  it('lists and reads inside a registered project (url-encoded names)', async () => {
    await register();
    const l = await get(`/api/fs/list?${q({ root: projectRoot, path: '.claude' })}`);
    expect(l.statusCode).toBe(200);
    expect(l.json().entries.map((e: any) => e.name)).toContain('settings.local.json');
    expect((await get(`/api/fs/list?${q({ root: projectRoot })}`)).statusCode).toBe(200);
    const r = await get(`/api/fs/read?root=${encodeURIComponent(projectRoot)}&path=${encodeURIComponent('ghi chú #1?.md')}`);
    expect(r.statusCode).toBe(200);
    expect(r.json().content).toBe('xin chào');
  });

  it('lists every file under a registered project; unknown root is 403', async () => {
    await register();
    writeFileSync(join(projectRoot, 'README.md'), '# hi');
    const r = await get(`/api/fs/files?${q({ root: projectRoot })}`);
    expect(r.statusCode).toBe(200);
    expect(r.json().files).toContain('README.md');
    expect(r.json().truncated).toBe(false);
    expect((await get(`/api/fs/files?${q({ root: tmpDir('af-other-') })}`)).statusCode).toBe(403);
  });

  it('refuses unknown roots and traversal with 403, missing dir with 404, bad params with 400', async () => {
    await register();
    expect((await get(`/api/fs/list?${q({ root: tmpDir('af-other-') })}`)).statusCode).toBe(403);
    expect((await get(`/api/fs/read?${q({ root: projectRoot, path: '../../etc/hosts' })}`)).statusCode).toBe(403);
    expect((await get('/api/fs/list')).statusCode).toBe(400);
    rmSync(projectRoot, { recursive: true, force: true });
    expect((await get(`/api/fs/list?${q({ root: projectRoot })}`)).statusCode).toBe(404);
  });

  it('roots: drops roots the guard refuses; a refused recent falls back to cwd', async () => {
    const p = (await register()) as { id: string };
    const stray = realpathSync(tmpDir('af-stray-'));
    execFileSync('git', ['init', '-q'], { cwd: stray });
    writeFileSync(join(stray, 'x.ts'), 'x');
    repo.insertSession({ id: 'sR', projectId: p.id, sliceId: null, cwd: projectRoot, claudeSessionId: null, runner: 'cli', state: 'new', title: 'T',
      tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false,
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' });
    repo.insertEvent({ t: 'tool.called', sessionId: 'sR', agentRef: 'main', toolUseId: 'u', name: 'Write', input: { file_path: join(stray, 'x.ts') } }, '2026-01-01T00:00:00Z');
    const r = await get('/api/fs/roots?session=sR');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ roots: [expect.objectContaining({ path: projectRoot, kind: 'cwd' })], recent: projectRoot, recentFile: null });
  });

  it('roots: reads only the write-bearing events of the session', async () => {
    const p = (await register()) as { id: string };
    repo.insertSession({ id: 'sE', projectId: p.id, sliceId: null, cwd: projectRoot, claudeSessionId: null, runner: 'cli', state: 'new', title: 'T',
      tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false,
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' });
    const all = vi.spyOn(repo, 'eventsForSession');
    const some = vi.spyOn(repo, 'eventsOfTypes');
    expect((await get('/api/fs/roots?session=sE')).statusCode).toBe(200);
    expect(all).not.toHaveBeenCalled();
    expect(some).toHaveBeenCalledWith('sE', ['tool.called', 'files.touched']);
  });

  it('roots: unknown session is 404', async () => {
    expect((await get('/api/fs/roots?session=nope')).statusCode).toBe(404);
    expect((await get('/api/fs/roots')).statusCode).toBe(400);
  });
});

describe('PUT /api/fs/write', () => {
  const put = (payload: unknown) => app.inject({ method: 'PUT', url: '/api/fs/write', headers: H, payload: payload as object });
  const read = (path: string) => get(`/api/fs/read?${q({ root: projectRoot, path })}`);

  it('read exposes mtimeMs; write replaces content, returns new mtime, keeps mode, leaves no temp', async () => {
    await register();
    const f = join(projectRoot, 'a.txt'); writeFileSync(f, 'old'); chmodSync(f, 0o640);
    const before = (await read('a.txt')).json();
    expect(before.mtimeMs).toBe(statSync(f).mtimeMs);
    const r = await put({ root: projectRoot, path: 'a.txt', content: 'nội dung mới', baseMtimeMs: before.mtimeMs });
    expect(r.statusCode).toBe(200);
    expect(readFileSync(f, 'utf8')).toBe('nội dung mới');
    expect(r.json()).toEqual({ mtimeMs: statSync(f).mtimeMs, size: Buffer.byteLength('nội dung mới') });
    expect(statSync(f).mode & 0o777).toBe(0o640);
    expect(readdirSync(projectRoot).filter((n) => n.includes('.af-tmp'))).toEqual([]);
  });

  it('baseMtimeMs null forces; a stale one is 409 with the current mtime and leaves the file', async () => {
    await register();
    const f = join(projectRoot, 'b.txt'); writeFileSync(f, 'x');
    const cur = statSync(f).mtimeMs;
    const c = await put({ root: projectRoot, path: 'b.txt', content: 'y', baseMtimeMs: cur - 5000 });
    expect(c.statusCode).toBe(409);
    expect(c.json()).toEqual({ error: 'conflict', mtimeMs: cur });
    expect(readFileSync(f, 'utf8')).toBe('x');
    expect((await put({ root: projectRoot, path: 'b.txt', content: 'y', baseMtimeMs: null })).statusCode).toBe(200);
    expect(readFileSync(f, 'utf8')).toBe('y');
  });

  it('refuses ../ and symlink escapes (403), unknown root (403), missing file (404), directory (400), bad body (400), >5MB (413)', async () => {
    await register();
    const outside = realpathSync(tmpDir('af-out-')); writeFileSync(join(outside, 'o.txt'), 'safe');
    symlinkSync(join(outside, 'o.txt'), join(projectRoot, 'link.txt'));
    const ok = { baseMtimeMs: null, content: 'pwn' };
    expect((await put({ ...ok, root: projectRoot, path: '../x' })).statusCode).toBe(403);
    expect((await put({ ...ok, root: projectRoot, path: 'link.txt' })).statusCode).toBe(403);
    expect(readFileSync(join(outside, 'o.txt'), 'utf8')).toBe('safe');
    expect((await put({ ...ok, root: outside, path: 'o.txt' })).statusCode).toBe(403);
    expect((await put({ ...ok, root: projectRoot, path: 'nope.txt' })).statusCode).toBe(404);
    expect(readdirSync(projectRoot)).not.toContain('nope.txt');
    expect((await put({ ...ok, root: projectRoot, path: '.claude' })).statusCode).toBe(400);
    expect((await put({ root: projectRoot, path: 'a', content: 1, baseMtimeMs: null })).statusCode).toBe(400);
    expect((await put({ root: projectRoot, path: 'a', content: 'x', baseMtimeMs: 'z' })).statusCode).toBe(400);
    writeFileSync(join(projectRoot, 'big.txt'), 's');
    expect((await put({ root: projectRoot, path: 'big.txt', content: 'a'.repeat(5 * 1024 * 1024 + 1), baseMtimeMs: null })).statusCode).toBe(413);
  });

  it('requires the token', async () => {
    expect((await app.inject({ method: 'PUT', url: '/api/fs/write', headers: { host: H.host }, payload: {} })).statusCode).toBe(401);
  });
});
