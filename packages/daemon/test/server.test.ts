import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import WebSocket from 'ws';
import { request as httpRequest } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { EventBus } from '../src/events/bus.ts';
import { Broker } from '../src/interactions/broker.ts';
import { PermissionService } from '../src/interactions/permission.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { buildServer, parseAnswer } from '../src/http/server.ts';
import { loadConfig } from '../src/config.ts';
import { WorldModel } from '../src/world/model.ts';
import { WatcherPool } from '../src/watch/watcher.ts';
import { FakeRunner, tick } from './fake-runner.ts';
import { tmpDir } from './helpers.ts';
import { McpLoginService } from '../src/mcp/login.ts';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { LineTracker } from '../src/workflow/line-tracker.ts';

let app: FastifyInstance, repo: Repo, bus: EventBus, broker: Broker, runner: FakeRunner, projectRoot: string, watcherPool: WatcherPool;
const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };

beforeEach(async () => {
  repo = new Repo(openDb(':memory:')); bus = new EventBus(repo); broker = new Broker(repo, bus); runner = new FakeRunner();
  const sessions = new SessionManager({ repo, bus, runner, onExit: (id) => broker.cancelForSession(id) });
  const permissions = new PermissionService({ repo, broker, onWaiting: (s, w) => sessions.setWaiting(s, w), agentRefOf: (s, t) => sessions.agentRefOf(s, t) });
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir() }), uiDir: null };
  const world = new WorldModel({ bus, broker, repo });
  watcherPool = new WatcherPool({ world, repo });
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool });
  projectRoot = tmpDir('af-project-');
});
afterEach(async () => { await watcherPool.stopAll(); await app.close(); });

const call = (method: 'GET' | 'POST', url: string, payload?: unknown, headers: Record<string, string> = H) =>
  app.inject({ method, url, payload: payload as any, headers });

describe('server', () => {
  it('rejects missing token, foreign origin and bad host', async () => {
    expect((await call('GET', '/api/state', undefined, { host: H.host })).statusCode).toBe(401);
    expect((await call('GET', '/api/state', undefined, { ...H, origin: 'https://evil.com' })).statusCode).toBe(403);
    expect((await call('GET', '/api/state', undefined, { ...H, host: 'evil.com' })).statusCode).toBe(403);
    expect((await call('POST', '/internal/permission', {}, { host: H.host })).statusCode).toBe(401);
  });

  it('cannot be bypassed by percent-encoding the path, and rejects the wrong auth shape per route', async () => {
    // find-my-way decodes the path before routing, so a raw-URL prefix check
    // (`req.url.startsWith('/api/')`) can be bypassed by percent-encoding a
    // character; the guard must classify by the matched route instead.
    expect((await call('GET', '/%61pi/state', undefined, { host: H.host })).statusCode).toBe(401);
    expect((await call('POST', '/%69nternal/permission', {}, { host: H.host })).statusCode).toBe(401);
    // A query token is only honored on /ws; every other protected route requires the bearer token.
    expect((await call('GET', `/api/state?token=${TOKEN}`, undefined, { host: H.host })).statusCode).toBe(401);
    expect((await call('GET', '/api/state', undefined, { ...H, origin: 'null' })).statusCode).toBe(403);
    expect((await call('GET', '/api/state', undefined, { authorization: H.authorization })).statusCode).toBe(403);
  });

  it('creates a project and a session, then accepts follow-up messages', async () => {
    expect((await call('POST', '/api/projects', { root: 'relative/path' })).statusCode).toBe(400);
    const p = (await call('POST', '/api/projects', { root: projectRoot })).json();
    const res = await call('POST', '/api/sessions', { projectId: p.id, text: 'hello' });
    expect(res.statusCode).toBe(201);
    const s = res.json();
    expect(runner.last.sent[0]).toEqual({ text: 'hello', images: undefined });
    const m = await call('POST', `/api/sessions/${s.id}/messages`, { text: 'more', images: [{ mediaType: 'image/png', dataBase64: 'aGk=' }] });
    expect(m.statusCode).toBe(200);
    expect(runner.last.sent[1].images).toHaveLength(1);
    expect((await call('POST', `/api/sessions/${s.id}/messages`, { text: 'x', images: [{ mediaType: 'text/html', dataBase64: 'x' }] })).statusCode).toBe(400);
    expect((await call('POST', `/api/sessions/${s.id}/messages`, { text: 123 })).statusCode).toBe(400);
    const state = (await call('GET', '/api/state')).json();
    expect(state.sessions).toHaveLength(1);
    expect((await call('GET', `/api/sessions/${s.id}/events`)).json().map((e: any) => e.t)).toContain('message.user');
  });

  it('routes a permission prompt to the inbox and back; a second answer is 409', async () => {
    const p = (await call('POST', '/api/projects', { root: projectRoot })).json();
    const s = (await call('POST', '/api/sessions', { projectId: p.id, text: 'go' })).json();
    const pending = call('POST', '/internal/permission', { sessionId: s.id, toolName: 'Bash', input: { command: 'ls' }, toolUseId: 't1' }, { host: H.host, authorization: H.authorization });
    await new Promise((r) => setTimeout(r, 50));
    const [i] = (await call('GET', '/api/state')).json().interactions;
    expect(i).toMatchObject({ kind: 'permission', payload: { toolName: 'Bash' } });
    expect(repo.getSession(s.id)!.state).toBe('waiting');
    expect((await call('POST', `/api/interactions/${i.id}/answer`, { answer: { kind: 'permission', decision: 'maybe' } })).statusCode).toBe(400);
    expect((await call('POST', `/api/interactions/${i.id}/answer`, { answer: { kind: 'permission', decision: 'allow' } })).statusCode).toBe(200);
    expect((await pending).json()).toEqual({ behavior: 'allow', updatedInput: { command: 'ls' } });
    expect((await call('POST', `/api/interactions/${i.id}/answer`, { answer: { kind: 'permission', decision: 'deny' } })).statusCode).toBe(409);
  });

  it('rejects a relative project root even when it resolves to an existing folder', async () => {
    expect((await call('POST', '/api/projects', { root: '.' })).statusCode).toBe(400);
  });

  it('interrupting a session expires its pending prompt and the held request is denied', async () => {
    const p = (await call('POST', '/api/projects', { root: projectRoot })).json();
    const s = (await call('POST', '/api/sessions', { projectId: p.id, text: 'go' })).json();
    const pending = call('POST', '/internal/permission', { sessionId: s.id, toolName: 'Bash', input: { command: 'ls' }, toolUseId: 't1' });
    await new Promise((r) => setTimeout(r, 50));
    const [i] = (await call('GET', '/api/state')).json().interactions;
    expect(repo.getSession(s.id)!.state).toBe('waiting');
    expect((await call('POST', `/api/sessions/${s.id}/interrupt`)).statusCode).toBe(204);
    expect(runner.last.interrupted).toBe(true);
    expect((await pending).json()).toMatchObject({ behavior: 'deny' });
    expect(repo.getInteraction(i.id)!.status).toBe('stale');
    expect((await call('GET', '/api/state')).json().interactions).toEqual([]);
    expect(repo.getSession(s.id)!.state).not.toBe('waiting');
  });

  it('expires the prompt when the bridge drops the held permission request', async () => {
    const p = (await call('POST', '/api/projects', { root: projectRoot })).json();
    const s = (await call('POST', '/api/sessions', { projectId: p.id, text: 'go' })).json();
    await app.listen({ host: '127.0.0.1', port: 0 });
    const port = (app.server.address() as any).port;
    const body = JSON.stringify({ sessionId: s.id, toolName: 'Bash', input: { command: 'ls' }, toolUseId: 't1' });
    const req = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/internal/permission',
      headers: { host: H.host, authorization: H.authorization, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } });
    req.on('error', () => {});
    req.end(body);
    await new Promise((r) => setTimeout(r, 100));
    const [i] = broker.pending();
    expect(i).toBeDefined();
    req.destroy();
    await new Promise((r) => setTimeout(r, 100));
    expect(repo.getInteraction(i.id)!.status).toBe('stale');
    expect(repo.getSession(s.id)!.state).not.toBe('waiting');
  });

  it('closes a live session (suspended) and treats closing a dead one as done', async () => {
    const p = (await call('POST', '/api/projects', { root: projectRoot })).json();
    const s = (await call('POST', '/api/sessions', { projectId: p.id, text: 'go' })).json();
    expect((await call('POST', `/api/sessions/${s.id}/close`)).statusCode).toBe(204);
    await tick();
    expect(runner.last.closed).toBe(true);
    expect(repo.getSession(s.id)!.state).toBe('suspended');
    expect((await call('POST', `/api/sessions/${s.id}/close`)).statusCode).toBe(204);
    expect((await call('POST', '/api/sessions/nope/close')).statusCode).toBe(404);
  });

  it('streams backlog and live events over WebSocket with a query token', async () => {
    const p = (await call('POST', '/api/projects', { root: projectRoot })).json();
    await call('POST', '/api/sessions', { projectId: p.id, text: 'hi' });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const port = (app.server.address() as any).port;
    const cfgHost = `127.0.0.1:${port}`;
    // guard is bound to 4870 in this test; connect with the allowed Host header
    const ws = new WebSocket(`ws://${cfgHost}/ws?since=0&token=${TOKEN}`, { headers: { host: H.host } });
    const got: any[] = [];
    ws.on('message', (m) => got.push(JSON.parse(String(m))));
    await new Promise((r) => ws.on('open', r));
    await tick(); await new Promise((r) => setTimeout(r, 50));
    expect(got.map((e) => e.t)).toContain('session.created');
    bus.publish({ t: 'message.user', sessionId: 'x', text: 'live', imageCount: 0 });
    await new Promise((r) => setTimeout(r, 50));
    expect(got.at(-1)).toMatchObject({ t: 'message.user', text: 'live' });
    ws.close();
    const denied = new WebSocket(`ws://${cfgHost}/ws?since=0`, { headers: { host: H.host } });
    const code = await new Promise((r) => denied.on('unexpected-response', (_req, res) => r(res.statusCode)));
    expect(code).toBe(401);
  });

  it('POST /internal/report stores a report; 401 without token; 404 for an unknown session; chat events omit it', async () => {
    const SID = 'rs1';
    repo.insertSession({ id: SID, projectId: repo.upsertProject(projectRoot).id, sliceId: null, cwd: projectRoot, claudeSessionId: null, runner: 'cli', state: 'running', title: 't',
      tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false, createdAt: 'x', updatedAt: 'x' });
    const ok = await call('POST', '/internal/report', { sessionId: SID, tool: 'step', input: { step: 'brainstorm', title: 'A', new: true } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ ok: true, text: 'W1 "A" · brainstorm' });
    expect((await call('POST', '/internal/report', { sessionId: SID, tool: 'step', input: {} }, { host: H.host })).statusCode).toBe(401);
    expect((await call('POST', '/internal/report', { sessionId: 'nope', tool: 'step', input: { step: 'brainstorm', title: 'A', new: true } })).statusCode).toBe(404);
    const evs = (await call('GET', `/api/sessions/${SID}/events`)).json() as { t: string }[];
    expect(evs.some((e) => e.t === 'line.reported')).toBe(false);
  });

  it('reads history transcripts and returns 404 for unknown ones', async () => {
    expect((await call('GET', '/api/history')).json()).toEqual([]);
    expect((await call('GET', '/api/history/nope/transcript')).statusCode).toBe(404);
  });

  it('parseAnswer rejects an array as question answers', () => {
    expect(() => parseAnswer({ kind: 'question', answers: ['a', 'b'] })).toThrow();
    expect(parseAnswer({ kind: 'question', answers: { q1: 'a' } })).toEqual({ kind: 'question', answers: { q1: 'a' } });
  });
});

describe('POST /api/sessions/:id/line/confirm', () => {
  it('200 confirms a delivered rocket; 400 bad body; 404 unknown session; 409 not a delivered rocket', async () => {
    const lines = new LineTracker({ repo, bus, watch: () => () => {} });
    const sessions = new SessionManager({ repo, bus, runner, onExit: () => {} });
    const permissions = new PermissionService({ repo, broker, onWaiting: () => {}, agentRefOf: () => 'main' });
    const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir() }), uiDir: null };
    const world = new WorldModel({ bus, broker, repo });
    const app2 = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool, lines });
    const p = (await call('POST', '/api/projects', { root: projectRoot })).json();
    const s = (await call('POST', '/api/sessions', { projectId: p.id, text: 'hello' })).json();
    const at = new Date().toISOString();
    const t = (name: string, input: Record<string, unknown>) =>
      repo.insertEvent({ t: 'tool.called', sessionId: s.id, agentRef: 'main', toolUseId: `t${Math.random()}`, name, input }, at);
    t('Skill', { skill: 'superpowers:brainstorming', args: 'A' });
    t('Write', { file_path: `${projectRoot}/src/x.ts` });
    t('Bash', { command: 'git merge --no-ff feat/a' });
    const post = (id: string, body: unknown) => app2.inject({ method: 'POST', url: `/api/sessions/${id}/line/confirm`, payload: body as any, headers: H });
    expect((await post(s.id, {})).statusCode).toBe(400);
    expect((await post(s.id, { unitId: 3 })).statusCode).toBe(400);
    expect((await post('nope', { unitId: 'rocket:idea:1' })).statusCode).toBe(404);
    expect((await post(s.id, { unitId: 'idea:1' })).statusCode).toBe(409);
    const ok = await post(s.id, { unitId: 'rocket:idea:1' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().units.some((u: { id: string }) => u.id === 'rocket:idea:1')).toBe(false);
    expect(repo.listConfirmed(s.id)).toEqual(['rocket:idea:1']);
    await app2.close();
  });
});

describe('POST /api/sessions/:id/account', () => {
  it('200 pins an idle session and returns it; 400 bad body / unknown account; 404 unknown session; 409 running', async () => {
    const accounts = {
      active: () => ({ id: 'A', configDir: null }), autoSwitch: () => true, label: (x: string) => `acc-${x}`, count: () => 2,
      recordUsage: () => {}, markLimited: () => '', pickTarget: () => null, setActive: () => {}, earliestReset: () => null, vendorOf: () => 'claude' as const, hasUsable: () => true,
      markExpired: () => false, clearExpired: () => false, configDirOf: (x: string) => `/acc/${x}`, usability: (x: string) => (x === 'A' || x === 'B' ? 'ok' as const : null),
      defaultVendor: () => 'claude' as const, setDefaultVendor: () => {},
    };
    const sessions = new SessionManager({ repo, bus, runner, accounts });
    const permissions = new PermissionService({ repo, broker, onWaiting: () => {}, agentRefOf: () => 'main' });
    const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir() }), uiDir: null };
    const world = new WorldModel({ bus, broker, repo });
    const app2 = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool });
    const post = (url: string, body: unknown) => app2.inject({ method: 'POST', url, payload: body as any, headers: H });
    const p = (await post('/api/projects', { root: projectRoot })).json();
    const s = (await post('/api/sessions', { projectId: p.id, text: 'hello' })).json();
    expect((await post(`/api/sessions/${s.id}/account`, { accountId: 'B' })).statusCode).toBe(409); // running
    runner.last.emit({ t: 'turn.finished', sessionId: s.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, durationMs: 1, isError: false });
    for (let i = 0; i < 5; i++) await tick();
    expect((await post(`/api/sessions/${s.id}/account`, {})).statusCode).toBe(400);
    expect((await post(`/api/sessions/${s.id}/account`, { accountId: 'Z' })).statusCode).toBe(400);
    expect((await post('/api/sessions/nope/account', { accountId: 'B' })).statusCode).toBe(404);
    const ok = await post(`/api/sessions/${s.id}/account`, { accountId: 'B' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ id: s.id, accountId: 'B', accountPinned: true, state: 'suspended' });
    await app2.close();
  });
});

describe('POST /api/sessions/:id/clear', () => {
  it('409 while running, 200 with the session once idle, 404 unknown', async () => {
    const p = (await call('POST', '/api/projects', { root: projectRoot })).json();
    const s = (await call('POST', '/api/sessions', { projectId: p.id, text: 'hello' })).json();
    const busy = await call('POST', `/api/sessions/${s.id}/clear`);
    expect(busy.statusCode).toBe(409);
    expect(busy.json().error).toBe('Running — wait until it finishes, then /clear');
    runner.last.emit({ t: 'turn.finished', sessionId: s.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, durationMs: 1, isError: false });
    for (let i = 0; i < 5; i++) await tick();
    const ok = await call('POST', `/api/sessions/${s.id}/clear`);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ id: s.id, state: 'idle' });
    expect(runner.last.sent.at(-1)!.text).toBe('/clear');
    expect((await call('POST', '/api/sessions/nope/clear')).statusCode).toBe(404);
  });
});

describe('session mcp routes', () => {
  const URL1 = 'https://mcp.sentry.dev/mcp';
  it('lists every server with its action, starts a login (202), reconnects, 404s unknown names', async () => {
    writeFileSync(join(projectRoot, '.mcp.json'), JSON.stringify({ mcpServers: {
      a: { command: 'a' },
      sentry: { command: 'npx', args: ['-y', 'mcp-remote', URL1] },
      c: { type: 'http', url: 'https://c/mcp' },
    } }));
    const spawn: any = vi.fn(() => Object.assign(new EventEmitter(), { kill: vi.fn() }));
    const sessions = new SessionManager({ repo, bus, runner });
    const permissions = new PermissionService({ repo, broker, onWaiting: () => {}, agentRefOf: () => 'main' as any });
    const world = new WorldModel({ bus, broker, repo });
    const pool = new WatcherPool({ world, repo });
    const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir() }), uiDir: null };
    const app2 = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool: pool,
      mcpLogins: new McpLoginService({ bus, onOk: () => {}, spawn }) });
    const c = (method: 'GET' | 'POST', url: string) => app2.inject({ method, url, headers: H });
    try {
      const p = repo.upsertProject(projectRoot);
      const s = sessions.create({ projectId: p.id, prompt: { text: 'hi' } });
      const list = await c('GET', `/api/sessions/${s.id}/mcp`);
      expect(list.json()).toEqual([
        { name: 'a', scope: 'project', action: 'reconnect' },
        { name: 'sentry', scope: 'project', action: 'login', url: URL1, state: null },
        { name: 'c', scope: 'project', action: 'login', url: 'https://c/mcp', state: null },
      ]);
      expect(JSON.stringify(list.json())).not.toContain('env');
      expect((await c('GET', '/api/sessions/zzz/mcp')).statusCode).toBe(404);
      expect((await c('POST', `/api/sessions/${s.id}/mcp/nope/login`)).statusCode).toBe(404);
      expect((await c('POST', `/api/sessions/${s.id}/mcp/a/login`)).statusCode).toBe(404);
      const r = await c('POST', `/api/sessions/${s.id}/mcp/sentry/login`);
      expect(r.statusCode).toBe(202);
      expect(r.json()).toEqual({ state: 'running' });
      expect(spawn).toHaveBeenCalledTimes(1);
      expect((await c('GET', `/api/sessions/${s.id}/mcp`)).json()[1]).toMatchObject({ name: 'sentry', state: 'running' });
      const rc = await c('POST', `/api/sessions/${s.id}/mcp/a/reconnect`);
      expect(rc.statusCode).toBe(202);
      expect(Array.isArray(rc.json().suspended)).toBe(true);
      expect((await c('POST', `/api/sessions/${s.id}/mcp/nope/reconnect`)).statusCode).toBe(404);
      expect((await c('GET', `/api/sessions/${s.id}/mcp-logins`)).statusCode).toBe(404);
      const cx = { ...s, id: 'cx1', vendor: 'codex' as const };
      repo.insertSession(cx);
      expect((await c('GET', `/api/sessions/${cx.id}/mcp`)).json()).toEqual([]); // Codex never loads MCP servers
      expect((await c('POST', `/api/sessions/${cx.id}/mcp/a/reconnect`)).statusCode).toBe(404);
      expect((await c('POST', `/api/sessions/${cx.id}/mcp/sentry/login`)).statusCode).toBe(404);
    } finally { await pool.stopAll(); await app2.close(); }
  });
});
