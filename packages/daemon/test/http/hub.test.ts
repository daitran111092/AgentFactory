import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { cpSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';
import { EventBus } from '../../src/events/bus.ts';
import { Broker } from '../../src/interactions/broker.ts';
import { PermissionService } from '../../src/interactions/permission.ts';
import { SessionManager } from '../../src/sessions/manager.ts';
import { buildServer } from '../../src/http/server.ts';
import { loadConfig } from '../../src/config.ts';
import { WorldModel } from '../../src/world/model.ts';
import { WatcherPool } from '../../src/watch/watcher.ts';
import { FakeRunner } from '../fake-runner.ts';
import { tmpDir } from '../helpers.ts';

let app: FastifyInstance, repo: Repo, bus: EventBus, broker: Broker, runner: FakeRunner, projectRoot: string, watcherPool: WatcherPool;
const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };

beforeEach(async () => {
  repo = new Repo(openDb(':memory:')); bus = new EventBus(repo); broker = new Broker(repo, bus); runner = new FakeRunner();
  const sessions = new SessionManager({ repo, bus, runner, onExit: (id) => broker.cancelForSession(id) });
  const permissions = new PermissionService({ repo, broker, onWaiting: (s, w) => sessions.setWaiting(s, w), agentRefOf: (s, t) => sessions.agentRefOf(s, t) });
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir(), FACTORY_DATA_DIR: tmpDir('af-data-') }), uiDir: null };
  const world = new WorldModel({ bus, broker, repo });
  watcherPool = new WatcherPool({ world, repo });
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool });
  projectRoot = tmpDir('af-project-');
});
afterEach(async () => { await watcherPool.stopAll(); await app.close(); });

const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = H) =>
  app.inject({ method, url, payload: payload as any, headers });

const PNG_B64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64');
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'hub-v1');

async function addHub(): Promise<string> {
  const root = tmpDir('af-hub-'); cpSync(HUB, root, { recursive: true });
  const res = await call('POST', '/api/projects', { root });
  return res.json().id;
}

describe('project inactive', () => {
  const sess = (projectId: string, state: string) => repo.insertSession({
    id: `s-${state}`, projectId, sliceId: null, cwd: '/w', claudeSessionId: null, runner: 'cli', state, title: 't', tokensIn: 0, tokensOut: 0, costUsd: 0,
    lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, vendor: 'claude', accountId: null, accountPinned: false,
    ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false, createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z',
  } as any);

  it('PATCH inactive stamps and clears inactiveAt', async () => {
    const id = await addHub();
    expect((await call('GET', '/api/projects')).json().find((p: any) => p.id === id)).toMatchObject({ inactiveAt: null });
    sess(id, 'idle');
    const on = (await call('PATCH', `/api/projects/${id}`, { inactive: true })).json();
    expect(typeof on.inactiveAt).toBe('string');
    expect((await call('PATCH', `/api/projects/${id}`, { inactive: false })).json()).toMatchObject({ inactiveAt: null });
    expect((await call('PATCH', `/api/projects/${id}`, { inactive: 'yes' })).statusCode).toBe(400);
  });

  it('refuses while a session is running', async () => {
    const id = await addHub();
    sess(id, 'running');
    expect((await call('PATCH', `/api/projects/${id}`, { inactive: true })).statusCode).toBe(409);
  });
});

describe('hub routes', () => {
  it('PATCH sets and clears the hub name, validates length, sets prompted', async () => {
    const id = await addHub();
    expect((await call('PATCH', `/api/projects/${id}`, { hubName: '  ALPHA ' })).json()).toMatchObject({ hubName: 'ALPHA' });
    expect((await call('PATCH', `/api/projects/${id}`, { hubPrompted: true })).json()).toMatchObject({ hubPrompted: true });
    expect((await call('PATCH', `/api/projects/${id}`, { hubName: 'x'.repeat(41) })).statusCode).toBe(400);
    expect((await call('PATCH', `/api/projects/${id}`, { hubName: '   ' })).statusCode).toBe(400);
    expect((await call('PATCH', `/api/projects/${id}`, { hubName: null })).json()).toMatchObject({ hubName: null });
  });

  it('uploads, serves and deletes the icon', async () => {
    const id = await addHub();
    const put = await call('PUT', `/api/projects/${id}/hub-icon`, { mediaType: 'image/png', dataBase64: PNG_B64 });
    expect(put.statusCode).toBe(200);
    expect(put.json().hubIconVersion).toMatch(/^\d+$/);
    const get = await call('GET', `/api/projects/${id}/hub-icon`);
    expect(get.statusCode).toBe(200);
    expect(get.headers['content-type']).toBe('image/png');
    expect(get.rawPayload.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    expect((await call('DELETE', `/api/projects/${id}/hub-icon`)).json().hubIconVersion).toBeNull();
    expect((await call('GET', `/api/projects/${id}/hub-icon`)).statusCode).toBe(404);
  });

  it('rejects unsafe or oversized icons and leaves the project unchanged', async () => {
    const id = await addHub();
    const svg = Buffer.from('<svg onload="x()"></svg>').toString('base64');
    expect((await call('PUT', `/api/projects/${id}/hub-icon`, { mediaType: 'image/svg+xml', dataBase64: svg })).statusCode).toBe(400);
    const big = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300_000)]).toString('base64');
    expect((await call('PUT', `/api/projects/${id}/hub-icon`, { mediaType: 'image/png', dataBase64: big })).statusCode).toBe(413);
    expect(repo.getProject(id)!.hubIconVersion).toBeNull();
    expect((await call('PUT', `/api/projects/nope/hub-icon`, { mediaType: 'image/png', dataBase64: PNG_B64 })).statusCode).toBe(404);
  });

  it('POST response and the last project.updated event both carry hubIdHint from the refresh', async () => {
    const beforeSeq = bus.lastSeq();
    const root = tmpDir('af-hub-'); cpSync(HUB, root, { recursive: true });
    const res = await call('POST', '/api/projects', { root });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.hubIdHint).toBe('ALPHA');
    const events = bus.since(beforeSeq).filter((e) => e.t === 'project.updated' && (e as any).project.id === body.id);
    expect(events.length).toBeGreaterThan(0);
    expect((events[events.length - 1] as any).project.hubIdHint).toBe('ALPHA');
  });

  it('renames, merges and splits zones', async () => {
    const id = await addHub();
    let zones = (await call('PATCH', `/api/projects/${id}/zones/sales-core`, { label: 'SALES' })).json();
    expect(zones.find((z: any) => z.key === 'sales-core').label).toBe('SALES');
    zones = (await call('PATCH', `/api/projects/${id}/zones/core-platform`, { mergeInto: 'sales-core' })).json();
    expect(zones.map((z: any) => [z.key, z.label, z.rawKeys])).toEqual([['~unzoned', 'Chưa phân zone', ['~unzoned']], ['sales-core', 'SALES', ['core-platform', 'sales-core']]]);
    zones = (await call('DELETE', `/api/projects/${id}/zones/sales-core/raw/core-platform`)).json();
    expect(zones.map((z: any) => z.key)).toEqual(['~unzoned', 'core-platform', 'sales-core']);
    expect((await call('PATCH', `/api/projects/${id}/zones/nope`, { label: 'x' })).statusCode).toBe(404);
    expect((await call('PATCH', `/api/projects/${id}/zones/sales-core`, { mergeInto: 'nope' })).statusCode).toBe(400);
    expect((await call('PATCH', `/api/projects/${id}/zones/sales-core`, { label: '' })).statusCode).toBe(400);
  });
});
