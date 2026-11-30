import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { SessionDTO, SessionEnvDTO } from '@af/shared';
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
import { tmpDir } from '../helpers.ts';

let app: FastifyInstance, watcherPool: WatcherPool, projectId: string, asked: string[];
const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };
const ENV: SessionEnvDTO = { git: { branch: 'main', dirty: true, ahead: 1, behind: 0 }, config: { claudeMd: 2, rules: 1, mcps: 3, hooks: 4 } };

beforeEach(async () => {
  const repo = new Repo(openDb(':memory:'));
  const bus = new EventBus(repo);
  const broker = new Broker(repo, bus);
  const sessions = new SessionManager({ repo, bus, runner: new FakeRunner() });
  const permissions = new PermissionService({ repo, broker, onWaiting: (s, w) => sessions.setWaiting(s, w), agentRefOf: (s, t) => sessions.agentRefOf(s, t) });
  const world = new WorldModel({ bus, broker, repo });
  watcherPool = new WatcherPool({ world, repo });
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir() }), uiDir: null };
  asked = [];
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool,
    readEnv: async (cwd) => { asked.push(cwd); return ENV; } });
  projectId = repo.upsertProject(tmpDir('af-proj-')).id;
});

afterEach(async () => {
  await watcherPool.stopAll();
  await app.close();
});

describe('GET /api/sessions/:id/env', () => {
  it('returns the env of the session cwd, computed per request', async () => {
    const created = await app.inject({ method: 'POST', url: '/api/sessions', payload: { projectId, text: 'hi' }, headers: H });
    const s = created.json() as SessionDTO;
    const res = await app.inject({ method: 'GET', url: `/api/sessions/${s.id}/env`, headers: H });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(ENV);
    await app.inject({ method: 'GET', url: `/api/sessions/${s.id}/env`, headers: H });
    expect(asked).toEqual([s.cwd, s.cwd]);
  });

  it('404 for an unknown session; 401 without the token', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/sessions/nope/env', headers: H })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/sessions/nope/env', headers: { host: H.host } })).statusCode).toBe(401);
  });
});
