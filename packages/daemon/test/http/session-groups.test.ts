import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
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

let app: FastifyInstance, runner: FakeRunner, repo: Repo, bus: EventBus, broker: Broker, watcherPool: WatcherPool, projectId: string;
const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };

beforeEach(async () => {
  repo = new Repo(openDb(':memory:'));
  bus = new EventBus(repo);
  broker = new Broker(repo, bus);
  runner = new FakeRunner();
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

const patch = (id: string, body: unknown) => call('PATCH', `/api/sessions/${id}`, body);

describe('session groups', () => {
  it('creates, renames and deletes a group, publishing the project list each time', async () => {
    const seen: AppEvent[] = [];
    bus.subscribe((e) => seen.push(e));
    const res = await call('POST', `/api/projects/${projectId}/groups`, { name: '  Margin  ' });
    expect(res.statusCode).toBe(201);
    const g = res.json();
    expect(g).toMatchObject({ projectId, name: 'Margin' });
    expect((await call('GET', '/api/state')).json().groups).toMatchObject([{ id: g.id, name: 'Margin' }]);

    expect((await call('PATCH', `/api/groups/${g.id}`, { name: 'Bugs' })).json().name).toBe('Bugs');
    const s = await createSession();
    expect((await patch(s.id, { groupId: g.id })).json().groupId).toBe(g.id);

    expect((await call('DELETE', `/api/groups/${g.id}`)).statusCode).toBe(204);
    expect(repo.getSession(s.id)!.groupId).toBeNull();
    const lists = seen.filter((e) => e.t === 'groups.updated').map((e) => (e as any).groups.length);
    expect(lists).toEqual([1, 1, 0]);
  });

  it('rejects an empty name and a group from another project', async () => {
    expect((await call('POST', `/api/projects/${projectId}/groups`, { name: ' ' })).statusCode).toBe(400);
    const other = repo.upsertProject(tmpDir('af-other-')).id;
    const g = repo.insertGroup(other, 'X');
    const s = await createSession();
    expect((await patch(s.id, { groupId: g.id })).statusCode).toBe(400);
  });

  it('moving to a group or archiving keeps updatedAt; Unarchive restarts the clock and keeps the group', async () => {
    const s = await createSession();
    const g = repo.insertGroup(projectId, 'G');
    repo.updateSession(s.id, { state: 'suspended' });
    const before = repo.getSession(s.id)!.updatedAt;
    await new Promise((r) => setTimeout(r, 5));
    await patch(s.id, { groupId: g.id });
    const archived = (await patch(s.id, { archived: true })).json() as SessionDTO;
    expect(archived.archivedAt).not.toBeNull();
    expect(archived.updatedAt).toBe(before);
    const back = (await patch(s.id, { archived: false })).json() as SessionDTO;
    expect(back.archivedAt).toBeNull();
    expect(back.groupId).toBe(g.id);
    expect(back.updatedAt > before).toBe(true);
  });

});

describe('unarchive is explicit', () => {
  it('runner housekeeping (a touching update) keeps the session archived; a new message unarchives it', async () => {
    const s = await createSession();
    repo.updateSession(s.id, { archivedAt: '2026-01-01T00:00:00Z' }, { touch: false });
    repo.updateSession(s.id, { state: 'suspended' });
    expect(repo.getSession(s.id)!.archivedAt).toBe('2026-01-01T00:00:00Z');
    const res = await call('POST', `/api/sessions/${s.id}/messages`, { text: 'back' });
    expect(res.statusCode).toBe(200);
    expect(repo.getSession(s.id)!.archivedAt).toBeNull();
  });

  it('a session archived mid-turn comes back out when that turn moves on', async () => {
    const s = await createSession();
    expect(repo.getSession(s.id)!.state).toBe('running');
    await patch(s.id, { archived: true });
    expect(repo.getSession(s.id)!.archivedAt).not.toBeNull();
    runner.last.emit({ t: 'turn.finished', sessionId: s.id, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, durationMs: 1, isError: false });
    await vi.waitFor(() => expect(repo.getSession(s.id)!.archivedAt).toBeNull());
  });

  it('a turn the CLI starts on its own (idle → running) brings an archived session back', async () => {
    const s = await createSession();
    runner.last.emit({ t: 'turn.finished', sessionId: s.id, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, durationMs: 1, isError: false });
    await vi.waitFor(() => expect(repo.getSession(s.id)!.state).toBe('idle'));
    await patch(s.id, { archived: true });
    runner.last.emit({ t: 'tool.called', sessionId: s.id, agentRef: 'main', toolUseId: 'bg1', name: 'Bash', input: { command: 'ls' } });
    await vi.waitFor(() => expect(repo.getSession(s.id)!.state).toBe('running'));
    expect(repo.getSession(s.id)!.archivedAt).toBeNull();
  });
});
