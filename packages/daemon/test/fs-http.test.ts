import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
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
import { FakeRunner } from './fake-runner.ts';
import { tmpDir } from './helpers.ts';

const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };
let app: FastifyInstance, projectRoot: string, repo: Repo;

beforeEach(async () => {
  repo = new Repo(openDb(':memory:')); const bus = new EventBus(repo); const broker = new Broker(repo, bus);
  const sessions = new SessionManager({ repo, bus, runner: new FakeRunner() });
  const permissions = new PermissionService({ repo, broker, onWaiting: () => {}, agentRefOf: () => 'main' });
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir() }), uiDir: null };
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions });
  projectRoot = realpathSync(tmpDir('af-fs-'));
  mkdirSync(join(projectRoot, '.claude'));
  writeFileSync(join(projectRoot, '.claude', 'settings.local.json'), '{}');
  writeFileSync(join(projectRoot, 'ghi chú #1?.md'), 'xin chào');
});
afterEach(async () => { await app.close(); });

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
    repo.insertSession({ id: 'sR', projectId: p.id, cwd: projectRoot, claudeSessionId: null, runner: 'cli', state: 'new', title: 'T',
      tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null,
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' });
    repo.insertEvent({ t: 'tool.called', sessionId: 'sR', agentRef: 'main', toolUseId: 'u', name: 'Write', input: { file_path: join(stray, 'x.ts') } }, '2026-01-01T00:00:00Z');
    const r = await get('/api/fs/roots?session=sR');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ roots: [expect.objectContaining({ path: projectRoot, kind: 'cwd' })], recent: projectRoot, recentFile: null });
  });

  it('roots: reads only the write-bearing events of the session', async () => {
    const p = (await register()) as { id: string };
    repo.insertSession({ id: 'sE', projectId: p.id, cwd: projectRoot, claudeSessionId: null, runner: 'cli', state: 'new', title: 'T',
      tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null,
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
