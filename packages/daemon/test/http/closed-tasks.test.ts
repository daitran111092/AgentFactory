import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AppEvent, SessionDTO } from '@af/shared';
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

let app: FastifyInstance, repo: Repo, bus: EventBus, watcherPool: WatcherPool, projectId: string;
const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };

beforeEach(async () => {
  repo = new Repo(openDb(':memory:'));
  bus = new EventBus(repo);
  const broker = new Broker(repo, bus);
  const runner = new FakeRunner();
  const sessions = new SessionManager({ repo, bus, runner, onExit: (id) => broker.cancelForSession(id) });
  const permissions = new PermissionService({ repo, broker, onWaiting: (s, w) => sessions.setWaiting(s, w), agentRefOf: (s, t) => sessions.agentRefOf(s, t) });
  const world = new WorldModel({ bus, broker, repo });
  watcherPool = new WatcherPool({ world, repo });
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir() }), uiDir: null };
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool });
  projectId = repo.upsertProject(tmpDir('af-proj-')).id;
});

afterEach(async () => {
  await watcherPool.stopAll();
  await app.close();
});

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = H) =>
  app.inject({ method, url, payload: payload as any, headers });

async function createSession(body: Record<string, unknown> = {}): Promise<SessionDTO> {
  const res = await call('POST', '/api/sessions', { projectId, text: 'hi', ...body });
  expect(res.statusCode).toBe(201);
  return res.json() as SessionDTO;
}


const events: AppEvent[] = [];
beforeEach(() => { events.length = 0; bus.subscribe((e) => events.push(e)); });


describe('closed tasks API', () => {
  it('closes ids (with / # :) via the body, broadcasts closed-tasks.updated, lists them in /api/state, keeps the event out of the transcript', async () => {
    const s = await createSession();
    const ids = ['task:/abs/plan.md#3', 'task:W1:T2'];
    const res = await call('POST', `/api/sessions/${s.id}/closed-tasks`, { unitIds: ids, closed: true });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(ids);
    const ev = events.filter((e) => e.t === 'closed-tasks.updated').at(-1) as Extract<AppEvent, { t: 'closed-tasks.updated' }>;
    expect(ev.sessionId).toBe(s.id);
    expect(ev.unitIds).toEqual(ids);
    const state = (await call('GET', '/api/state')).json();
    expect(state.closedTasks).toHaveLength(2);
    const tr = (await call('GET', `/api/sessions/${s.id}/events`)).json() as AppEvent[];
    expect(tr.some((e) => e.t === 'closed-tasks.updated')).toBe(false);
  });

  it('reopens with closed: false', async () => {
    const s = await createSession();
    await call('POST', `/api/sessions/${s.id}/closed-tasks`, { unitIds: ['task:/abs/plan.md#3', 'task:W1:T2'], closed: true });
    const res = await call('POST', `/api/sessions/${s.id}/closed-tasks`, { unitIds: ['task:W1:T2'], closed: false });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(['task:/abs/plan.md#3']);
  });

  it('rejects bad bodies and an unknown session', async () => {
    const s = await createSession();
    const url = `/api/sessions/${s.id}/closed-tasks`;
    expect((await call('POST', url, { unitIds: [], closed: true })).statusCode).toBe(400);
    expect((await call('POST', url, { unitIds: [1], closed: true })).statusCode).toBe(400);
    expect((await call('POST', url, { unitIds: [''], closed: true })).statusCode).toBe(400);
    expect((await call('POST', url, { unitIds: ['task:a'] })).statusCode).toBe(400);
    expect((await call('POST', '/api/sessions/nope/closed-tasks', { unitIds: ['task:a'], closed: true })).statusCode).toBe(404);
  });
});
