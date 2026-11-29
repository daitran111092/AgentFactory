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

describe('pins API', () => {
  it('pins a user/assistant message using the stored text, broadcasts pins.updated, lists them in /api/state', async () => {
    const s = await createSession();
    const a = bus.publish({ t: 'message.assistant', sessionId: s.id, agentRef: 'main', text: '1. A\n2. B' });
    const res = await call('POST', `/api/sessions/${s.id}/pins`, { seq: a.seq });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([expect.objectContaining({ sessionId: s.id, seq: a.seq, role: 'assistant', text: '1. A\n2. B' })]);
    const ev = events.filter((e) => e.t === 'pins.updated').at(-1) as Extract<AppEvent, { t: 'pins.updated' }>;
    expect(ev.sessionId).toBe(s.id);
    expect(ev.pins.map((p) => p.seq)).toEqual([a.seq]);
    const state = (await call('GET', '/api/state')).json();
    expect(state.pins.map((p: { seq: number }) => p.seq)).toEqual([a.seq]);
    // pins.updated stays out of the chat transcript
    const tr = (await call('GET', `/api/sessions/${s.id}/events`)).json() as AppEvent[];
    expect(tr.some((e) => e.t === 'pins.updated')).toBe(false);
  });

  it('unpins and broadcasts the remaining list', async () => {
    const s = await createSession();
    const u = bus.publish({ t: 'message.user', sessionId: s.id, text: 'todo?', imageCount: 0 });
    await call('POST', `/api/sessions/${s.id}/pins`, { seq: u.seq });
    const res = await call('DELETE', `/api/sessions/${s.id}/pins/${u.seq}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
    const ev = events.filter((e) => e.t === 'pins.updated').at(-1) as Extract<AppEvent, { t: 'pins.updated' }>;
    expect(ev.pins).toEqual([]);
  });

  it('rejects a bad seq, a non-message event, another session\'s event and an unknown session', async () => {
    const s = await createSession();
    const other = await createSession();
    const t = bus.publish({ t: 'tool.called', sessionId: s.id, agentRef: 'main', toolUseId: 'x', name: 'Bash', input: {} });
    const o = bus.publish({ t: 'message.user', sessionId: other.id, text: 'x', imageCount: 0 });
    expect((await call('POST', `/api/sessions/${s.id}/pins`, { seq: 'x' })).statusCode).toBe(400);
    expect((await call('POST', `/api/sessions/${s.id}/pins`, { seq: t.seq })).statusCode).toBe(400);
    expect((await call('POST', `/api/sessions/${s.id}/pins`, { seq: o.seq })).statusCode).toBe(404);
    expect((await call('POST', '/api/sessions/nope/pins', { seq: o.seq })).statusCode).toBe(404);
    expect((await call('DELETE', `/api/sessions/${s.id}/pins/abc`)).statusCode).toBe(400);
  });
});
