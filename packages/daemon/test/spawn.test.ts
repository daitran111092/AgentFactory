import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Interaction, SessionDTO } from '@af/shared';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { EventBus } from '../src/events/bus.ts';
import { Broker } from '../src/interactions/broker.ts';
import { PermissionService } from '../src/interactions/permission.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { SpawnService, lastAssistantText } from '../src/sessions/spawn.ts';
import { buildServer, parseAnswer } from '../src/http/server.ts';
import { loadConfig } from '../src/config.ts';
import { WorldModel } from '../src/world/model.ts';
import { WatcherPool } from '../src/watch/watcher.ts';
import { FakeRunner, tick } from './fake-runner.ts';
import { tmpDir } from './helpers.ts';
import { stubAccounts } from './stub-accounts.ts';

let app: FastifyInstance, repo: Repo, bus: EventBus, broker: Broker, runner: FakeRunner, sessions: SessionManager, watcherPool: WatcherPool;
let home: string, away: string; // project ids: the parent's and the spawn target
const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };

beforeEach(async () => {
  repo = new Repo(openDb(':memory:')); bus = new EventBus(repo); broker = new Broker(repo, bus); runner = new FakeRunner();
  sessions = new SessionManager({ repo, bus, runner, onExit: (id) => broker.cancelForSession(id) });
  const permissions = new PermissionService({ repo, broker, onWaiting: (s, w) => sessions.setWaiting(s, w), agentRefOf: (s, t) => sessions.agentRefOf(s, t) });
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir() }), uiDir: null };
  const world = new WorldModel({ bus, broker, repo });
  watcherPool = new WatcherPool({ world, repo });
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool });
  home = repo.upsertProject(tmpDir('af-home-')).id;
  away = repo.upsertProject(tmpDir('af-away-')).id;
});
afterEach(async () => { await watcherPool.stopAll(); await app.close(); });

const call = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as any, headers: H });

function parent(over: Partial<SessionDTO> = {}): SessionDTO {
  const s: SessionDTO = {
    id: `p-${Math.random().toString(36).slice(2)}`, projectId: home, sliceId: null, cwd: repo.getProject(home)!.root, claudeSessionId: null, runner: 'cli',
    state: 'running', title: 'parent', tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'acceptEdits', effort: 'high',
    favorite: false, needsReview: false, accountId: 'acc-2', vendor: 'claude', accountPinned: true, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null,
    parentId: null, following: false, familyColor: null, inReview: false, createdAt: 'x', updatedAt: 'x', ...over,
  };
  repo.insertSession(s);
  return s;
}

/** Starts a held POST /internal/spawn and returns it with the spawn card it raised. */
async function spawn(parentId: string, body: Record<string, unknown> = {}) {
  const before = new Set(broker.pending().map((i) => i.id));
  const res = call('POST', '/internal/spawn', { sessionId: parentId, projectId: away, prompt: 'do the thing', ...body });
  let card: Interaction | undefined;
  for (let i = 0; i < 50 && !card; i++) { await tick(); card = broker.pending().find((x) => !before.has(x.id)); }
  if (!card) throw new Error('no spawn card raised');
  return { res, card };
}
const answer = (id: string, a: Record<string, unknown>) => call('POST', `/api/interactions/${id}/answer`, { answer: { kind: 'spawn', ...a } });
const children = (pid: string) => repo.listSessions().filter((s) => s.parentId === pid);

describe('spawn', () => {
  it('spawn creates child after create answer', async () => {
    const p = parent();
    const { res, card } = await spawn(p.id, { title: 'Child job' });
    expect(card).toMatchObject({ kind: 'spawn', sessionId: p.id, projectId: home,
      payload: { kind: 'spawn', projectId: away, title: 'Child job', prompt: 'do the thing', permissionMode: 'acceptEdits' } });
    expect((card.payload as any).projectName).toBe(repo.getProject(away)!.name);
    expect(children(p.id)).toHaveLength(0); // nothing before the answer
    expect((await answer(card.id, { decision: 'create' })).statusCode).toBe(200);
    const r = await res;
    expect(r.statusCode).toBe(201);
    const [child] = children(p.id);
    expect(r.json()).toEqual({ sessionId: child.id, title: 'Child job' });
    const pc = repo.getSession(p.id)!.familyColor;
    expect(pc).toBe('sky');
    expect(child).toMatchObject({ projectId: away, parentId: p.id, following: true, familyColor: pc, title: 'Child job',
      permissionMode: 'acceptEdits', effort: 'high', accountId: 'acc-2', accountPinned: true });
    const start = runner.starts.at(-1)!;
    expect(start.opts.sessionId).toBe(child.id);
    expect(start.h.sent[0]).toMatchObject({ text: 'do the thing' });
    expect(start.opts).toMatchObject({ permissionMode: 'acceptEdits', effort: 'high' });
  });

  it('deny → 403/no session', async () => {
    const p = parent();
    const { res, card } = await spawn(p.id);
    await answer(card.id, { decision: 'deny' });
    const r = await res;
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: 'denied' });
    expect(children(p.id)).toHaveLength(0);
    expect(runner.starts).toHaveLength(0);
    expect(repo.getSession(p.id)!.familyColor).toBeNull();
  });

  it('edited prompt used (and an edited mode)', async () => {
    const p = parent();
    const { res, card } = await spawn(p.id);
    await answer(card.id, { decision: 'create', prompt: 'better prompt', permissionMode: 'auto' });
    expect((await res).statusCode).toBe(201);
    const [child] = children(p.id);
    expect(runner.last.sent[0]).toMatchObject({ text: 'better prompt' });
    expect(child.permissionMode).toBe('auto');
  });

  it('plan parent → child default', async () => {
    const p = parent({ permissionMode: 'plan' });
    const { res, card } = await spawn(p.id);
    expect((card.payload as any).permissionMode).toBe('default');
    await answer(card.id, { decision: 'create' });
    await res;
    expect(children(p.id)[0].permissionMode).toBe('default');
  });

  it('bypassPermissions parent → child default', async () => {
    const p = parent({ permissionMode: 'bypassPermissions' });
    const { res, card } = await spawn(p.id);
    await answer(card.id, { decision: 'create' });
    await res;
    expect(children(p.id)[0].permissionMode).toBe('default');
  });

  it('parallel spawns', async () => {
    const p = parent();
    const a = await spawn(p.id, { title: 'A' });
    const b = await spawn(p.id, { title: 'B' });
    expect(broker.pending().filter((i) => i.kind === 'spawn')).toHaveLength(2);
    await answer(a.card.id, { decision: 'deny' });
    await answer(b.card.id, { decision: 'create' });
    expect((await a.res).statusCode).toBe(403);
    expect((await b.res).statusCode).toBe(201);
    expect(children(p.id).map((c) => c.title)).toEqual(['B']);
  });

  it('family color: grandchildren inherit, a new family takes the least-used color', async () => {
    const p = parent();
    let s = await spawn(p.id);
    await answer(s.card.id, { decision: 'create' });
    const child = (await s.res).json().sessionId as string;
    s = await spawn(child);
    expect(s.card.sessionId).toBe(child);
    await answer(s.card.id, { decision: 'create' });
    const grand = repo.getSession((await s.res).json().sessionId)!;
    expect(grand.parentId).toBe(child);
    expect(grand.familyColor).toBe('sky');
    expect(repo.getSession(child)!.familyColor).toBe('sky');

    const q = parent();
    s = await spawn(q.id);
    await answer(s.card.id, { decision: 'create' });
    await s.res;
    expect(repo.getSession(q.id)!.familyColor).toBe('blue');

    // Every member of the sky family done → sky is free again.
    for (const id of [p.id, child, grand.id]) repo.updateSession(id, { state: 'done' });
    const r = parent();
    s = await spawn(r.id);
    await answer(s.card.id, { decision: 'create' });
    await s.res;
    expect(repo.getSession(r.id)!.familyColor).toBe('sky');
  });

  it('404 for an unknown project or parent; nothing raised', async () => {
    const p = parent();
    expect((await call('POST', '/internal/spawn', { sessionId: p.id, projectId: 'nope', prompt: 'x' })).statusCode).toBe(404);
    expect((await call('POST', '/internal/spawn', { sessionId: 'nope', projectId: away, prompt: 'x' })).statusCode).toBe(404);
    expect((await call('POST', '/internal/spawn', { sessionId: p.id, projectId: away, prompt: '  ' })).statusCode).toBe(400);
    expect(broker.pending()).toHaveLength(0);
  });

  it('lists projects, children and child results', async () => {
    const p = parent();
    const projects = (await call('GET', '/internal/projects')).json();
    expect(projects).toEqual(expect.arrayContaining([{ id: away, name: repo.getProject(away)!.name, path: repo.getProject(away)!.root }]));
    const s = await spawn(p.id, { title: 'Kid' });
    await answer(s.card.id, { decision: 'create' });
    const kid = (await s.res).json().sessionId as string;
    expect((await call('GET', `/internal/children?sessionId=${p.id}`)).json()).toEqual([
      { id: kid, title: 'Kid', projectId: away, projectName: repo.getProject(away)!.name, state: 'running', following: true },
    ]);
    bus.publish({ t: 'message.assistant', sessionId: kid, agentRef: 'main', text: 'first' });
    bus.publish({ t: 'message.assistant', sessionId: kid, agentRef: 'sub:x', text: 'sub noise' });
    bus.publish({ t: 'message.assistant', sessionId: kid, agentRef: 'main', text: 'final answer' });
    expect(await lastAssistantText(repo, kid)).toBe('final answer');
    const r = await call('GET', `/internal/child-result?sessionId=${p.id}&childId=${kid}`);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ state: 'running', lastError: null, text: 'final answer' });
  });

  it('child-result rejects non-child', async () => {
    const p = parent();
    const other = parent();
    expect((await call('GET', `/internal/child-result?sessionId=${p.id}&childId=${other.id}`)).statusCode).toBe(403);
  });

  it('PATCH following', async () => {
    const p = parent();
    const kid = parent({ parentId: p.id, following: true });
    const r = await call('PATCH', `/api/sessions/${kid.id}`, { following: false });
    expect(r.statusCode).toBe(200);
    expect(r.json().following).toBe(false);
    expect(repo.getSession(kid.id)!.following).toBe(false);
    expect((await call('PATCH', `/api/sessions/${p.id}`, { following: true })).statusCode).toBe(400);
    expect((await call('PATCH', `/api/sessions/${kid.id}`, { following: 'yes' })).statusCode).toBe(400);
  });

  it('expires the card when the caller goes away', async () => {
    const p = parent();
    const waits: boolean[] = [];
    const svc = new SpawnService({ repo, bus, broker, sessions, onWaiting: (_s, w) => waits.push(w) });
    const ac = new AbortController();
    const pending = svc.spawn(p.id, { projectId: away, prompt: 'x' }, ac.signal);
    const card = broker.pending()[0];
    ac.abort();
    await expect(pending).rejects.toThrow();
    expect(repo.getInteraction(card.id)!.status).toBe('stale');
    expect(children(p.id)).toHaveLength(0);
    expect(waits).toEqual([true, false]);
  });

  it('ignores an unchecked app mode in the answer (relay path skips parseAnswer)', async () => {
    const p = parent();
    const { res, card } = await spawn(p.id);
    broker.answer(card.id, { kind: 'spawn', decision: 'create', permissionMode: 'bypassPermissions' });
    expect((await res).statusCode).toBe(201);
    expect(children(p.id)[0].permissionMode).toBe('acceptEdits');
    expect(runner.starts.at(-1)!.opts.permissionMode).toBe('acceptEdits');
  });

  it('ignores a non-string prompt in the answer (relay path skips parseAnswer)', async () => {
    const p = parent();
    const { res, card } = await spawn(p.id);
    broker.answer(card.id, { kind: 'spawn', decision: 'create', prompt: 42 as unknown as string });
    expect((await res).statusCode).toBe(201);
    expect(runner.starts.at(-1)!.opts.prompt!.text).toBe((card.payload as { prompt: string }).prompt);
  });

  it('a child runs on its parent vendor, not the global defaultVendor', async () => {
    const mgr = new SessionManager({ repo, bus, runner, accounts: stubAccounts('codex') });
    const svc = new SpawnService({ repo, bus, broker, sessions: mgr, onWaiting: () => {} });
    const p = parent(); // Claude parent pinned to Claude account acc-2
    const pending = svc.spawn(p.id, { projectId: away, prompt: 'x' });
    broker.answer(broker.pending()[0].id, { kind: 'spawn', decision: 'create' });
    const { sessionId } = await pending;
    expect(repo.getSession(sessionId)).toMatchObject({ vendor: 'claude', accountId: 'acc-2', accountPinned: true, permissionMode: 'acceptEdits' });
    expect(runner.starts.at(-1)!.opts.vendor).toBe('claude');
  });

  it('leaves the parent uncolored when creating the child fails', async () => {
    const p = parent();
    const svc = new SpawnService({ repo, bus, broker, sessions: { create: () => { throw new Error('boom'); } }, onWaiting: () => {} });
    const pending = svc.spawn(p.id, { projectId: away, prompt: 'x' });
    broker.answer(broker.pending()[0].id, { kind: 'spawn', decision: 'create' });
    await expect(pending).rejects.toThrow('boom');
    expect(repo.getSession(p.id)!.familyColor).toBeNull();
  });

  it('holds the parent in waiting while the card is pending', async () => {
    const p = parent({ state: 'running' });
    const a = await spawn(p.id);
    expect(repo.getSession(p.id)!.state).toBe('waiting');
    const b = await spawn(p.id);
    await answer(a.card.id, { decision: 'deny' });
    await a.res;
    expect(repo.getSession(p.id)!.state).toBe('waiting'); // b still pending
    broker.expire(b.card.id);
    await b.res;
    expect(repo.getSession(p.id)!.state).toBe('running');
    const c = await spawn(p.id);
    await answer(c.card.id, { decision: 'create' });
    await c.res;
    expect(repo.getSession(p.id)!.state).toBe('running');
  });

  it('parses spawn answers', () => {
    expect(parseAnswer({ kind: 'spawn', decision: 'create', prompt: 'p', permissionMode: 'auto' })).toEqual({ kind: 'spawn', decision: 'create', prompt: 'p', permissionMode: 'auto' });
    expect(parseAnswer({ kind: 'spawn', decision: 'deny' })).toEqual({ kind: 'spawn', decision: 'deny', prompt: undefined, permissionMode: undefined });
    expect(() => parseAnswer({ kind: 'spawn', decision: 'maybe' })).toThrow();
    expect(() => parseAnswer({ kind: 'spawn', decision: 'create', permissionMode: 'bypassPermissions' })).toThrow();
  });
});
