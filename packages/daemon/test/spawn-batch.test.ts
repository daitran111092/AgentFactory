import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Interaction, SessionDTO } from '@af/shared';
import { openDb, type Db } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { EventBus } from '../src/events/bus.ts';
import { Broker } from '../src/interactions/broker.ts';
import { PermissionService } from '../src/interactions/permission.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { SpawnService, type SpawnBatchRequest } from '../src/sessions/spawn.ts';
import { buildServer, parseAnswer } from '../src/http/server.ts';
import { loadConfig } from '../src/config.ts';
import { WorldModel } from '../src/world/model.ts';
import { WatcherPool } from '../src/watch/watcher.ts';
import { AppError } from '../src/util/errors.ts';
import { FakeRunner, tick } from './fake-runner.ts';
import { tmpDir } from './helpers.ts';

let app: FastifyInstance, db: Db, repo: Repo, bus: EventBus, broker: Broker, runner: FakeRunner, sessions: SessionManager, watcherPool: WatcherPool;
let home: string, a1: string, a2: string, a3: string; // project ids: the parent's and three split targets
const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };

beforeEach(async () => {
  db = openDb(':memory:');
  repo = new Repo(db); bus = new EventBus(repo); broker = new Broker(repo, bus); runner = new FakeRunner();
  sessions = new SessionManager({ repo, bus, runner, onExit: (id) => broker.cancelForSession(id) });
  const permissions = new PermissionService({ repo, broker, onWaiting: (s, w) => sessions.setWaiting(s, w), agentRefOf: (s, t) => sessions.agentRefOf(s, t) });
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir() }), uiDir: null };
  const world = new WorldModel({ bus, broker, repo });
  watcherPool = new WatcherPool({ world, repo });
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool });
  home = repo.upsertProject(tmpDir('af-home-')).id;
  a1 = repo.upsertProject(tmpDir('af-a1-')).id;
  a2 = repo.upsertProject(tmpDir('af-a2-')).id;
  a3 = repo.upsertProject(tmpDir('af-a3-')).id;
});
afterEach(async () => { await watcherPool.stopAll(); await app.close(); });

const call = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as any, headers: H });

function parent(over: Partial<SessionDTO> = {}): SessionDTO {
  const s: SessionDTO = {
    id: `p-${Math.random().toString(36).slice(2)}`, projectId: home, sliceId: null, cwd: repo.getProject(home)!.root, claudeSessionId: null, runner: 'cli', vendor: 'claude',
    state: 'running', title: 'parent', tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'acceptEdits', effort: 'high',
    favorite: false, needsReview: false, accountId: 'acc-2', accountPinned: true, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null,
    parentId: null, following: false, familyColor: null, inReview: false, createdAt: 'x', updatedAt: 'x', ...over,
  };
  repo.insertSession(s);
  return s;
}

const rows3 = (): SpawnBatchRequest[] => [
  { projectId: a1, title: 'One', prompt: 'do one', items: ['T-1', 'T-2'] },
  { projectId: a2, title: 'Two', prompt: 'do two' },
  { projectId: a3, title: 'Three', prompt: 'do three', items: ['T-9'], vendor: 'claude' },
];

/** Starts a held POST /internal/spawn-batch and returns it with the batch card it raised. */
async function batch(parentId: string, rows: unknown[] = rows3()) {
  const before = new Set(broker.pending().map((i) => i.id));
  const res = call('POST', '/internal/spawn-batch', { sessionId: parentId, sessions: rows });
  let card: Interaction | undefined;
  for (let i = 0; i < 50 && !card; i++) { await tick(); card = broker.pending().find((x) => !before.has(x.id)); }
  if (!card) throw new Error('no spawn_batch card raised');
  return { res, card };
}
const answer = (id: string, a: Record<string, unknown>) => call('POST', `/api/interactions/${id}/answer`, { answer: { kind: 'spawn_batch', ...a } });
const children = (pid: string) => repo.listSessions().filter((s) => s.parentId === pid).sort((x, y) => x.createdAt.localeCompare(y.createdAt));

describe('spawn batch', () => {
  it('creates included rows in order', async () => {
    const p = parent();
    const { res, card } = await batch(p.id);
    expect(card).toMatchObject({ kind: 'spawn_batch', sessionId: p.id, projectId: home });
    expect(card.payload).toEqual({ kind: 'spawn_batch', rows: [
      { projectId: a1, projectName: repo.getProject(a1)!.name, title: 'One', prompt: 'do one', items: ['T-1', 'T-2'], vendor: 'claude', permissionMode: 'acceptEdits' },
      { projectId: a2, projectName: repo.getProject(a2)!.name, title: 'Two', prompt: 'do two', items: [], vendor: 'claude', permissionMode: 'acceptEdits' },
      { projectId: a3, projectName: repo.getProject(a3)!.name, title: 'Three', prompt: 'do three', items: ['T-9'], vendor: 'claude', permissionMode: 'acceptEdits' },
    ] });
    expect(children(p.id)).toHaveLength(0);
    expect((await answer(card.id, { decision: 'create', rows: [{ index: 1, include: false }] })).statusCode).toBe(200);
    const r = await res;
    expect(r.statusCode).toBe(201);
    const ids = runner.starts.map((s) => s.opts.sessionId);
    expect(runner.starts.map((s) => s.h.sent[0].text)).toEqual(['do one', 'do three']);
    expect(r.json()).toEqual({
      created: [{ index: 0, sessionId: ids[0], title: 'One' }, { index: 2, sessionId: ids[1], title: 'Three' }],
      skipped: [{ index: 1, reason: 'excluded by the user' }],
    });
    const pc = repo.getSession(p.id)!.familyColor;
    expect(pc).toBe('sky');
    for (const [i, id] of ids.entries()) {
      expect(repo.getSession(id!)).toMatchObject({ projectId: [a1, a3][i], parentId: p.id, following: true, familyColor: pc,
        permissionMode: 'acceptEdits', effort: 'high', accountId: 'acc-2', accountPinned: true });
    }
  });

  it('edited prompt and mode per row', async () => {
    const p = parent();
    const { res, card } = await batch(p.id);
    await answer(card.id, { decision: 'create', rows: [
      { index: 0, include: true, prompt: 'better one', permissionMode: 'auto' },
      { index: 2, include: true, permissionMode: 'default' },
    ] });
    expect((await res).statusCode).toBe(201);
    expect(runner.starts.map((s) => [s.h.sent[0].text, s.opts.permissionMode])).toEqual([
      ['better one', 'auto'], ['do two', 'acceptEdits'], ['do three', 'default'],
    ]);
  });

  it('deny → 403 nothing created', async () => {
    const p = parent();
    const { res, card } = await batch(p.id);
    await answer(card.id, { decision: 'deny', rows: [] });
    const r = await res;
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: 'denied' });
    expect(children(p.id)).toHaveLength(0);
    expect(runner.starts).toHaveLength(0);
    expect(repo.getSession(p.id)!.familyColor).toBeNull();
  });

  it('zero included is deny', async () => {
    const p = parent();
    const { res, card } = await batch(p.id);
    await answer(card.id, { decision: 'create', rows: [0, 1, 2].map((index) => ({ index, include: false })) });
    expect((await res).statusCode).toBe(403);
    expect(runner.starts).toHaveLength(0);
  });

  it('missing answer row = included', async () => {
    const p = parent();
    const { res, card } = await batch(p.id);
    await answer(card.id, { decision: 'create', rows: [] });
    const r = await res;
    expect(r.statusCode).toBe(201);
    expect(r.json().created.map((c: { index: number }) => c.index)).toEqual([0, 1, 2]);
    expect(r.json().skipped).toEqual([]);
  });

  it('out-of-range index ignored', async () => {
    const p = parent();
    const { res, card } = await batch(p.id);
    await answer(card.id, { decision: 'create', rows: [{ index: 7, include: false }, { index: -1, include: false }, { index: 1, include: false }] });
    const r = await res;
    expect(r.statusCode).toBe(201);
    expect(r.json().created.map((c: { index: number }) => c.index)).toEqual([0, 2]);
  });

  it('malformed relay answer', async () => {
    const p = parent();
    let s = await batch(p.id);
    broker.answer(s.card.id, { kind: 'spawn_batch', decision: 'create', rows: 'x' as any });
    expect((await s.res).json().created).toHaveLength(3);

    const q = parent();
    s = await batch(q.id);
    broker.answer(s.card.id, { kind: 'spawn_batch', decision: 'create', rows: [
      null, 'junk', { index: '0', include: false }, { index: 0, include: 'yes' as any, prompt: 42 as any, permissionMode: 'bypassPermissions' }, { index: 1.5, include: false },
    ] as any });
    const r = await s.res;
    expect(r.statusCode).toBe(201);
    expect(r.json().created.map((c: { index: number }) => c.index)).toEqual([0, 1, 2]);
    const first = runner.starts.find((x) => x.opts.sessionId === r.json().created[0].sessionId)!;
    expect(first.h.sent[0].text).toBe('do one');
    expect(first.opts.permissionMode).toBe('acceptEdits');
  });

  it('validation 400 before card', async () => {
    const p = parent();
    const row = (over: Record<string, unknown> = {}) => ({ projectId: a1, title: 't', prompt: 'p', ...over });
    const bad: unknown[][] = [
      [row()],
      Array.from({ length: 11 }, () => row()),
      [row(), row({ projectId: 'nope' })],
      [row(), row({ vendor: 'codex' })],
      [row(), row({ title: '  ' })],
      [row({ prompt: '' }), row()],
    ];
    for (const rows of bad) {
      const r = await call('POST', '/internal/spawn-batch', { sessionId: p.id, sessions: rows });
      expect(r.statusCode, JSON.stringify(rows)).toBe(400);
    }
    const codex = await call('POST', '/internal/spawn-batch', { sessionId: p.id, sessions: [row(), row({ vendor: 'codex' })] });
    expect(codex.json().error).toBe('Codex sessions are not available yet');
    expect((await call('POST', '/internal/spawn-batch', { sessionId: p.id, sessions: 'x' })).statusCode).toBe(400);
    expect((await call('POST', '/internal/spawn-batch', { sessionId: p.id, sessions: [row(), row({ items: [1] })] })).statusCode).toBe(400);
    expect((await call('POST', '/internal/spawn-batch', { sessionId: p.id, sessions: [row(), row({ vendor: 'x' })] })).statusCode).toBe(400);
    const idx = await call('POST', '/internal/spawn-batch', { sessionId: p.id, sessions: [row(), row({ title: 5 })] });
    expect(idx.json().error).toContain('sessions[1].title');
    expect((await call('POST', '/internal/spawn-batch', { sessionId: 'nope', sessions: [row(), row()] })).statusCode).toBe(404);
    expect(broker.pending()).toHaveLength(0);
    expect(repo.getSession(p.id)!.state).toBe('running');
  });

  it('row create failure skips', async () => {
    const p = parent();
    const { res, card } = await batch(p.id);
    db.prepare('DELETE FROM projects WHERE id = ?').run(a2); // removed while the card is pending
    await answer(card.id, { decision: 'create', rows: [] });
    const r = await res;
    expect(r.statusCode).toBe(201);
    expect(r.json().created.map((c: { index: number }) => c.index)).toEqual([0, 2]);
    expect(r.json().skipped).toEqual([{ index: 1, reason: 'Project not found' }]);
  });

  it('family color once, parent colored after first success', async () => {
    const p = parent();
    let calls = 0;
    const flaky = { create: (r: Parameters<SessionManager['create']>[0]) => {
      calls++;
      if (calls === 1) throw new AppError(500, 'boom');
      return sessions.create(r);
    } };
    const svc = new SpawnService({ repo, bus, broker, sessions: flaky, onWaiting: () => {} });
    const pending = svc.spawnBatch(p.id, rows3());
    broker.answer(broker.pending()[0].id, { kind: 'spawn_batch', decision: 'create', rows: [] });
    const out = await pending;
    expect(out.skipped).toEqual([{ index: 0, reason: 'boom' }]);
    expect(out.created.map((c) => c.index)).toEqual([1, 2]);
    const colors = out.created.map((c) => repo.getSession(c.sessionId)!.familyColor);
    expect(colors).toEqual(['sky', 'sky']);
    expect(repo.getSession(p.id)!.familyColor).toBe('sky');

    // Every row failing leaves the parent uncolored.
    const q = parent();
    const broken = new SpawnService({ repo, bus, broker, sessions: { create: () => { throw new Error('nope'); } }, onWaiting: () => {} });
    const all = broken.spawnBatch(q.id, rows3());
    broker.answer(broker.pending()[0].id, { kind: 'spawn_batch', decision: 'create', rows: [] });
    expect((await all).created).toEqual([]);
    expect(repo.getSession(q.id)!.familyColor).toBeNull();
  });

  it('batch and single cards share waiting', async () => {
    const p = parent({ state: 'running' });
    const b = await batch(p.id);
    expect(repo.getSession(p.id)!.state).toBe('waiting');
    const single = call('POST', '/internal/spawn', { sessionId: p.id, projectId: a1, prompt: 'solo' });
    let card: Interaction | undefined;
    for (let i = 0; i < 50 && !card; i++) { await tick(); card = broker.pending().find((x) => x.kind === 'spawn'); }
    await call('POST', `/api/interactions/${card!.id}/answer`, { answer: { kind: 'spawn', decision: 'deny' } });
    expect((await single).statusCode).toBe(403);
    expect(repo.getSession(p.id)!.state).toBe('waiting'); // batch still pending
    await answer(b.card.id, { decision: 'deny', rows: [] });
    await b.res;
    expect(repo.getSession(p.id)!.state).toBe('running');
  });

  it('abort expires card → 409', async () => {
    const p = parent();
    const waits: boolean[] = [];
    const svc = new SpawnService({ repo, bus, broker, sessions, onWaiting: (_s, w) => waits.push(w) });
    const ac = new AbortController();
    const pending = svc.spawnBatch(p.id, rows3(), ac.signal);
    const card = broker.pending()[0];
    ac.abort();
    await expect(pending).rejects.toMatchObject({ status: 409 });
    expect(repo.getInteraction(card.id)!.status).toBe('stale');
    expect(children(p.id)).toHaveLength(0);
    expect(waits).toEqual([true, false]);
  });

  it('parses spawn_batch answers', () => {
    expect(parseAnswer({ kind: 'spawn_batch', decision: 'create', rows: [{ index: 0, include: true, prompt: 'p', permissionMode: 'auto' }, { index: 1, include: false }] }))
      .toEqual({ kind: 'spawn_batch', decision: 'create', rows: [{ index: 0, include: true, prompt: 'p', permissionMode: 'auto' }, { index: 1, include: false }] });
    // Invalid optional fields are dropped, not kept.
    expect(parseAnswer({ kind: 'spawn_batch', decision: 'create', rows: [{ index: 0, include: true, prompt: 42, permissionMode: 'bypassPermissions' }] }))
      .toEqual({ kind: 'spawn_batch', decision: 'create', rows: [{ index: 0, include: true }] });
    expect(parseAnswer({ kind: 'spawn_batch', decision: 'deny' })).toEqual({ kind: 'spawn_batch', decision: 'deny', rows: [] });
    expect(() => parseAnswer({ kind: 'spawn_batch', decision: 'maybe', rows: [] })).toThrow();
    expect(() => parseAnswer({ kind: 'spawn_batch', decision: 'create', rows: 'x' })).toThrow();
    expect(() => parseAnswer({ kind: 'spawn_batch', decision: 'create', rows: [{ index: 'a', include: true }] })).toThrow();
    expect(() => parseAnswer({ kind: 'spawn_batch', decision: 'create', rows: [{ index: 0, include: 'yes' }] })).toThrow();
  });
});
