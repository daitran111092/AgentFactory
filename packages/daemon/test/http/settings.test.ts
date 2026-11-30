import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AppEvent } from '@af/shared';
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

let app: FastifyInstance, repo: Repo, bus: EventBus, runner: FakeRunner, watcherPool: WatcherPool, projectId: string;
const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };

beforeEach(async () => {
  repo = new Repo(openDb(':memory:')); bus = new EventBus(repo); runner = new FakeRunner();
  const broker = new Broker(repo, bus);
  const sessions = new SessionManager({ repo, bus, runner, onExit: (id) => broker.cancelForSession(id) });
  const permissions = new PermissionService({ repo, broker, onWaiting: (s, w) => sessions.setWaiting(s, w), agentRefOf: (s, t) => sessions.agentRefOf(s, t) });
  const world = new WorldModel({ bus, broker, repo });
  watcherPool = new WatcherPool({ world, repo });
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir() }), uiDir: null };
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool });
  projectId = repo.upsertProject(tmpDir('af-proj-')).id;
});
afterEach(async () => { await watcherPool.stopAll(); await app.close(); });

const call = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown, headers: Record<string, string> = H) =>
  app.inject({ method, url, payload: payload as any, headers });
async function create(body: Record<string, unknown> = {}) {
  const res = await call('POST', '/api/sessions', { projectId, text: 'hi', ...body });
  expect(res.statusCode).toBe(201);
  return res.json();
}
const JUNK_MODES: unknown[] = ['bypassPermissions', 'dontAsk', 'yolo', '', 42, null];
const JUNK_EFFORTS: unknown[] = ['none', 'ultra', 'HIGH', '', 3, true];

describe('POST /api/sessions · permission mode + effort', () => {
  it('stores the chosen mode and effort and starts claude with them', async () => {
    const s = await create({ permissionMode: 'plan', effort: 'high' });
    expect(s).toMatchObject({ permissionMode: 'plan', effort: 'high' });
    expect(repo.getSession(s.id)).toMatchObject({ permissionMode: 'plan', effort: 'high' });
    expect(runner.starts[0].opts).toMatchObject({ permissionMode: 'plan', effort: 'high' });
  });

  it('defaults to default mode and no effort', async () => {
    const s = await create();
    expect(s).toMatchObject({ permissionMode: 'default', effort: null });
    expect(runner.starts[0].opts).toMatchObject({ permissionMode: 'default', effort: null });
  });

  it('stores the chosen model and starts claude with it; rejects junk and flag-like values', async () => {
    const s = await create({ model: 'claude-fable-5-2' });
    expect(repo.getSession(s.id)).toMatchObject({ model: 'claude-fable-5-2' });
    expect(runner.starts[0].opts).toMatchObject({ model: 'claude-fable-5-2' });
    for (const model of ['--dangerously-skip-permissions', '', 42, 'a b', 'x'.repeat(129)]) {
      const res = await call('POST', '/api/sessions', { projectId, text: 'x', model });
      expect(res.statusCode, `model ${JSON.stringify(model)}`).toBe(400);
    }
  });

  it('rejects bypassPermissions, dontAsk and junk (Review Focus 1)', async () => {
    for (const permissionMode of JUNK_MODES) {
      const res = await call('POST', '/api/sessions', { projectId, text: 'x', permissionMode });
      expect(res.statusCode, `permissionMode ${JSON.stringify(permissionMode)}`).toBe(400);
    }
    for (const effort of JUNK_EFFORTS) {
      const res = await call('POST', '/api/sessions', { projectId, text: 'x', effort });
      expect(res.statusCode, `effort ${JSON.stringify(effort)}`).toBe(400);
    }
    expect(repo.listSessions()).toEqual([]);
    expect(runner.starts).toEqual([]);
  });
});
describe('PATCH /api/sessions/:id/settings', () => {
  it('live session: goes over the control channel, stores and publishes session.updated', async () => {
    const s = await create();
    const events: AppEvent[] = [];
    bus.subscribe((e) => events.push(e));
    const res = await call('PATCH', `/api/sessions/${s.id}/settings`, { permissionMode: 'acceptEdits', effort: 'low' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ session: { id: s.id, permissionMode: 'acceptEdits', effort: 'low' }, appliesOnRestart: false });
    expect(runner.last.controls).toEqual([
      { subtype: 'set_permission_mode', mode: 'acceptEdits' },
      { subtype: 'apply_flag_settings', settings: { effortLevel: 'low' } },
    ]);
    expect(events.filter((e) => e.t === 'session.updated').at(-1)).toMatchObject({ session: { permissionMode: 'acceptEdits', effort: 'low' } });
  });

  it('502 and nothing stored when claude rejects the change', async () => {
    const s = await create();
    runner.last.controlMode = 'error';
    const res = await call('PATCH', `/api/sessions/${s.id}/settings`, { permissionMode: 'plan' });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toMatch(/claude did not apply the change/);
    expect(repo.getSession(s.id)!.permissionMode).toBe('default');
  });

  it('Ruling R2: 502 with the permission mode change persisted when the effort control then fails', async () => {
    const s = await create();
    const events: AppEvent[] = [];
    bus.subscribe((e) => events.push(e));
    runner.last.controlMode = 'errorEffort';
    const res = await call('PATCH', `/api/sessions/${s.id}/settings`, { permissionMode: 'acceptEdits', effort: 'low' });
    expect(res.statusCode).toBe(502);
    expect(repo.getSession(s.id)).toMatchObject({ permissionMode: 'acceptEdits', effort: null });
    expect(events.filter((e) => e.t === 'session.updated').at(-1)).toMatchObject({ session: { permissionMode: 'acceptEdits' } });
  });

  it('no process: stored right away for the next start', async () => {
    const s = await create();
    expect((await call('POST', `/api/sessions/${s.id}/close`)).statusCode).toBe(204);
    const res = await call('PATCH', `/api/sessions/${s.id}/settings`, { permissionMode: 'auto', effort: 'max' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ session: { permissionMode: 'auto', effort: 'max', state: 'suspended' }, appliesOnRestart: false });
    expect(runner.starts[0].h.controls).toEqual([]);
  });

  it('effort null while live is stored and reported as appliesOnRestart', async () => {
    const s = await create({ effort: 'high' });
    const res = await call('PATCH', `/api/sessions/${s.id}/settings`, { effort: null });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ session: { effort: null }, appliesOnRestart: true });
    expect(runner.last.controls).toEqual([]);
  });

  it('rejects bypassPermissions, dontAsk and junk (Review Focus 1)', async () => {
    const s = await create();
    for (const permissionMode of JUNK_MODES) {
      const res = await call('PATCH', `/api/sessions/${s.id}/settings`, { permissionMode });
      expect(res.statusCode, `permissionMode ${JSON.stringify(permissionMode)}`).toBe(400);
    }
    for (const effort of JUNK_EFFORTS) {
      const res = await call('PATCH', `/api/sessions/${s.id}/settings`, { effort });
      expect(res.statusCode, `effort ${JSON.stringify(effort)}`).toBe(400);
    }
    expect(runner.last.controls).toEqual([]);
    expect(repo.getSession(s.id)).toMatchObject({ permissionMode: 'default', effort: null });
  });

  it('404 for an unknown session, 400 for an empty change', async () => {
    expect((await call('PATCH', '/api/sessions/nope/settings', { permissionMode: 'plan' })).statusCode).toBe(404);
    const s = await create();
    expect((await call('PATCH', `/api/sessions/${s.id}/settings`, {})).statusCode).toBe(400);
  });

  it('401 without a token, 403 with a foreign Origin (Fix round 1 #5)', async () => {
    const s = await create();
    expect((await call('PATCH', `/api/sessions/${s.id}/settings`, { permissionMode: 'plan' }, { host: H.host })).statusCode).toBe(401);
    expect((await call('PATCH', `/api/sessions/${s.id}/settings`, { permissionMode: 'plan' }, { ...H, origin: 'https://evil.com' })).statusCode).toBe(403);
    expect(runner.last.controls).toEqual([]);
    expect(repo.getSession(s.id)!.permissionMode).toBe('default');
  });
});
