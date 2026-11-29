import { describe, it, expect, beforeEach, afterEach } from 'vitest';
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
import { FakeRunner, tick } from './fake-runner.ts';
import { tmpDir } from './helpers.ts';

let app: FastifyInstance, repo: Repo, bus: EventBus, broker: Broker, runner: FakeRunner, projectRoot: string;
const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };

beforeEach(async () => {
  repo = new Repo(openDb(':memory:')); bus = new EventBus(repo); broker = new Broker(repo, bus); runner = new FakeRunner();
  const sessions = new SessionManager({ repo, bus, runner, onExit: (id) => broker.cancelForSession(id) });
  const permissions = new PermissionService({ repo, broker, onWaiting: (s, w) => sessions.setWaiting(s, w), agentRefOf: (s, t) => sessions.agentRefOf(s, t) });
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir() }), uiDir: null };
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions });
  projectRoot = tmpDir('af-project-');
});
afterEach(async () => { await app.close(); });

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

  it('reads history transcripts and returns 404 for unknown ones', async () => {
    expect((await call('GET', '/api/history')).json()).toEqual([]);
    expect((await call('GET', '/api/history/nope/transcript')).statusCode).toBe(404);
  });

  it('parseAnswer rejects an array as question answers', () => {
    expect(() => parseAnswer({ kind: 'question', answers: ['a', 'b'] })).toThrow();
    expect(parseAnswer({ kind: 'question', answers: { q1: 'a' } })).toEqual({ kind: 'question', answers: { q1: 'a' } });
  });
});
