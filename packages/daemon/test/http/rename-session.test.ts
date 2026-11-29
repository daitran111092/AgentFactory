import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AppEvent, SessionDTO } from '@af/shared';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';
import { EventBus } from '../../src/events/bus.ts';
import { Broker } from '../../src/interactions/broker.ts';
import { PermissionService } from '../../src/interactions/permission.ts';
import { SessionManager } from '../../src/sessions/manager.ts';
import { buildServer } from '../../src/http/server.ts';
import { loadConfig } from '../../src/config.ts';
import { FakeRunner } from '../fake-runner.ts';
import { tmpDir } from '../helpers.ts';

let app: FastifyInstance, repo: Repo, bus: EventBus, projectId: string;
const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };

beforeEach(async () => {
  repo = new Repo(openDb(':memory:'));
  bus = new EventBus(repo);
  const broker = new Broker(repo, bus);
  const runner = new FakeRunner();
  const sessions = new SessionManager({ repo, bus, runner, onExit: (id) => broker.cancelForSession(id) });
  const permissions = new PermissionService({ repo, broker, onWaiting: (s, w) => sessions.setWaiting(s, w), agentRefOf: (s, t) => sessions.agentRefOf(s, t) });
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir() }), uiDir: null };
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions });
  projectId = repo.upsertProject(tmpDir('af-proj-')).id;
});

afterEach(async () => {
  await app.close();
});

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = H) =>
  app.inject({ method, url, payload: payload as any, headers });

async function createSession(body: Record<string, unknown> = {}): Promise<SessionDTO> {
  const res = await call('POST', '/api/sessions', { projectId, text: 'hi', ...body });
  expect(res.statusCode).toBe(201);
  return res.json() as SessionDTO;
}

describe('PATCH /api/sessions/:id', () => {

  it('updates the title and returns the updated SessionDTO', async () => {
    const s = await createSession({ title: 'original title' });
    const res = await call('PATCH', `/api/sessions/${s.id}`, { title: 'new title' });
    expect(res.statusCode).toBe(200);
    const body = res.json() as SessionDTO;
    expect(body.id).toBe(s.id);
    expect(body.title).toBe('new title');
  });

  it('trims whitespace from the title', async () => {
    const s = await createSession();
    const res = await call('PATCH', `/api/sessions/${s.id}`, { title: '  trimmed  ' });
    expect(res.statusCode).toBe(200);
    expect(res.json().title).toBe('trimmed');
  });

  it('returns 400 for an empty title', async () => {
    const s = await createSession();
    const res = await call('PATCH', `/api/sessions/${s.id}`, { title: '' });
    expect(res.statusCode).toBe(400);
  });

  it('returns 400 for a whitespace-only title', async () => {
    const s = await createSession();
    const res = await call('PATCH', `/api/sessions/${s.id}`, { title: '   ' });
    expect(res.statusCode).toBe(400);
  });

  it('returns 400 when no patchable fields are provided', async () => {
    const s = await createSession();
    const res = await call('PATCH', `/api/sessions/${s.id}`, {});
    expect(res.statusCode).toBe(400);
  });

  it('returns 404 for a non-existent session id', async () => {
    const res = await call('PATCH', '/api/sessions/nonexistent-id', { title: 'any' });
    expect(res.statusCode).toBe(404);
  });

  it('persists the new title so GET /api/state reflects it', async () => {
    const s = await createSession({ title: 'before' });
    await call('PATCH', `/api/sessions/${s.id}`, { title: 'after' });
    const snapshot = (await call('GET', '/api/state')).json();
    const found = snapshot.sessions.find((ss: SessionDTO) => ss.id === s.id);
    expect(found).toBeDefined();
    expect(found!.title).toBe('after');
  });

  it('publishes a session.updated event with the new title', async () => {
    const s = await createSession({ title: 'old' });
    const events: AppEvent[] = [];
    bus.subscribe((e) => events.push(e));
    await call('PATCH', `/api/sessions/${s.id}`, { title: 'renamed' });
    const updated = events.filter((e) => e.t === 'session.updated');
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({ t: 'session.updated', session: { id: s.id, title: 'renamed' } });
  });

  it('returns 401 without a token', async () => {
    const s = await createSession();
    const res = await call('PATCH', `/api/sessions/${s.id}`, { title: 'x' }, { host: H.host });
    expect(res.statusCode).toBe(401);
  });

  it('returns 403 with a foreign Origin', async () => {
    const s = await createSession();
    const res = await call('PATCH', `/api/sessions/${s.id}`, { title: 'x' }, { ...H, origin: 'https://evil.com' });
    expect(res.statusCode).toBe(403);
  });

  it('toggles favorite (true then false) and publishes session.updated', async () => {
    const s = await createSession();
    expect(s.favorite).toBe(false);

    const events: AppEvent[] = [];
    bus.subscribe((e) => events.push(e));

    const on = await call('PATCH', `/api/sessions/${s.id}`, { favorite: true });
    expect(on.statusCode).toBe(200);
    expect((on.json() as SessionDTO).favorite).toBe(true);

    const off = await call('PATCH', `/api/sessions/${s.id}`, { favorite: false });
    expect((off.json() as SessionDTO).favorite).toBe(false);

    const updates = events.filter((e) => e.t === 'session.updated');
    expect(updates.length).toBeGreaterThanOrEqual(2);
    expect(updates[updates.length - 1]).toMatchObject({ session: { favorite: false } });
  });

  it('Mark Done: PATCH needsReview false clears it; non-boolean is 400', async () => {
    const s = await createSession();
    const off = await call('PATCH', `/api/sessions/${s.id}`, { needsReview: false });
    expect(off.statusCode).toBe(200);
    expect((off.json() as SessionDTO).needsReview).toBe(false);
    expect((await call('PATCH', `/api/sessions/${s.id}`, { needsReview: 'no' })).statusCode).toBe(400);
  });

  it('returns 400 when favorite is not a boolean', async () => {
    const s = await createSession();
    const res = await call('PATCH', `/api/sessions/${s.id}`, { favorite: 'yes' });
    expect(res.statusCode).toBe(400);
  });
});

describe('DELETE /api/sessions/:id', () => {
  it('returns 404 for an unknown session', async () => {
    const res = await call('DELETE', '/api/sessions/nope');
    expect(res.statusCode).toBe(404);
  });

  it('returns 409 while the session is still live', async () => {
    const s = await createSession();
    const res = await call('DELETE', `/api/sessions/${s.id}`);
    expect(res.statusCode).toBe(409);
  });

  it('204 removes the row, prunes state, publishes session.removed', async () => {
    const s = await createSession();
    await call('POST', `/api/sessions/${s.id}/close`);

    const events: AppEvent[] = [];
    bus.subscribe((e) => events.push(e));

    const res = await call('DELETE', `/api/sessions/${s.id}`);
    expect(res.statusCode).toBe(204);
    expect(repo.getSession(s.id)).toBeUndefined();

    const snap = (await call('GET', '/api/state')).json();
    expect(snap.sessions.find((x: SessionDTO) => x.id === s.id)).toBeUndefined();

    const removed = events.find((e) => e.t === 'session.removed');
    expect(removed).toMatchObject({ t: 'session.removed', sessionId: s.id, projectId });
  });

  it('returns 401 without a token', async () => {
    const s = await createSession();
    await call('POST', `/api/sessions/${s.id}/close`);
    const res = await call('DELETE', `/api/sessions/${s.id}`, undefined, { host: H.host });
    expect(res.statusCode).toBe(401);
  });
});
