import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import WebSocket from 'ws';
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
import { tmpDir } from '../helpers.ts';

let app: FastifyInstance, repo: Repo, watcherPool: WatcherPool;
const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };

beforeEach(async () => {
  repo = new Repo(openDb(':memory:'));
  const bus = new EventBus(repo);
  const broker = new Broker(repo, bus);
  const sessions = new SessionManager({ repo, bus, runner: new FakeRunner(), onExit: (id) => broker.cancelForSession(id) });
  const permissions = new PermissionService({ repo, broker, onWaiting: (s, w) => sessions.setWaiting(s, w), agentRefOf: (s, t) => sessions.agentRefOf(s, t) });
  const world = new WorldModel({ bus, broker, repo });
  watcherPool = new WatcherPool({ world, repo });
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir() }), uiDir: null };
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool });
});

afterEach(async () => {
  await watcherPool.stopAll();
  await app.close();
});

const post = (payload: unknown, headers: Record<string, string> = H) =>
  app.inject({ method: 'POST', url: '/api/presence', payload: payload as any, headers });
const stored = () => {
  const v = repo.getAppSetting('ui_presence');
  return v === undefined ? undefined : JSON.parse(v);
};

describe('POST /api/presence', () => {
  it('requires the token', async () => {
    const res = await post({ clientId: 'A', sessionId: 'X', focused: true }, { host: H.host });
    expect(res.statusCode).toBe(401);
    expect(stored()).toBeUndefined();
  });

  it('records the presence in app_settings.ui_presence', async () => {
    const res = await post({ clientId: 'A', sessionId: 'X', focused: true });
    expect(res.statusCode).toBe(204);
    const v = stored();
    expect(v).toMatchObject({ sessionId: 'X', focused: true });
    expect(v.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('accepts a null sessionId', async () => {
    expect((await post({ clientId: 'A', sessionId: null, focused: false })).statusCode).toBe(204);
    expect(stored()).toMatchObject({ sessionId: null, focused: false });
  });

  it.each([
    ['missing body', undefined],
    ['missing clientId', { sessionId: 'X', focused: true }],
    ['empty clientId', { clientId: '', sessionId: 'X', focused: true }],
    ['long clientId', { clientId: 'a'.repeat(129), sessionId: 'X', focused: true }],
    ['numeric sessionId', { clientId: 'A', sessionId: 5, focused: true }],
    ['missing sessionId', { clientId: 'A', focused: true }],
    ['empty sessionId', { clientId: 'A', sessionId: '', focused: true }],
    ['long sessionId', { clientId: 'A', sessionId: 'x'.repeat(257), focused: true }],
    ['string focused', { clientId: 'A', sessionId: 'X', focused: 'true' }],
    ['missing focused', { clientId: 'A', sessionId: 'X' }],
  ])('rejects %s with 400', async (_name, body) => {
    const res = await post(body);
    expect(res.statusCode).toBe(400);
    expect(stored()).toBeUndefined();
  });

  it('a blurred tab does not override the focused one', async () => {
    await post({ clientId: 'A', sessionId: 'X', focused: true });
    await post({ clientId: 'B', sessionId: 'Y', focused: false });
    expect(stored()).toMatchObject({ sessionId: 'X', focused: true });
  });

  it('closing the client /ws marks it not focused', async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;
    await post({ clientId: 'A', sessionId: 'X', focused: true });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${TOKEN}&client=A`, { headers: { host: H.host } });
    await new Promise<void>((res, rej) => { ws.once('open', () => res()); ws.once('error', rej); });
    expect(stored()).toMatchObject({ focused: true });
    ws.close();
    await expect.poll(() => stored()?.focused, { timeout: 2000 }).toBe(false);
    expect(stored().sessionId).toBe('X');
  });
});
