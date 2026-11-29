import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { openDb, type Db } from '../../src/store/db.ts';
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

let app: FastifyInstance, repo: Repo, broker: Broker, runner: FakeRunner, watcherPool: WatcherPool;
let db: Db;
let root: string, claudeProjectsDir: string, projectId: string, sliceId: string;
const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };

beforeEach(async () => {
  db = openDb(':memory:');
  repo = new Repo(db);
  const bus = new EventBus(repo);
  broker = new Broker(repo, bus);
  runner = new FakeRunner();
  const sessions = new SessionManager({ repo, bus, runner, onExit: (id) => broker.cancelForSession(id) });
  const permissions = new PermissionService({ repo, broker, onWaiting: (s, w) => sessions.setWaiting(s, w), agentRefOf: (s, t) => sessions.agentRefOf(s, t) });
  const world = new WorldModel({ bus, broker, repo });
  watcherPool = new WatcherPool({ world, repo });
  claudeProjectsDir = mkdtempSync(join(tmpdir(), 'af-claude-projects-'));
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: claudeProjectsDir }), uiDir: null };
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool });

  root = mkdtempSync(join(tmpdir(), 'af-gate-'));
  mkdirSync(join(root, 'aidlc-docs'), { recursive: true });
  writeFileSync(
    join(root, 'aidlc-docs', 'aidlc-state.md'),
    '- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n- **Next human gate:** affinity\n',
  );

  const p = (await call('POST', '/api/projects', { root })).json();
  projectId = p.id;
  sliceId = `${projectId}:SLICE-main`;
});

afterEach(async () => {
  await watcherPool.stopAll();
  await app.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(claudeProjectsDir, { recursive: true, force: true });
});

function call(method: 'GET' | 'POST', url: string, payload?: unknown, headers: Record<string, string> = H) {
  return app.inject({ method, url, payload: payload as any, headers });
}

async function pendingGate() {
  const state = (await call('GET', '/api/state')).json();
  const gate = state.interactions.find((i: any) => i.kind === 'gate');
  expect(gate).toBeDefined();
  return gate;
}

describe('POST /api/interactions/:id/answer for a gate', () => {
  it('answers 200, marks it answered, and routes to a new session (none existed) with routedSessionId in the response', async () => {
    const gate = await pendingGate();
    expect(gate.sliceId).toBe(sliceId);

    const res = await call('POST', `/api/interactions/${gate.id}/answer`, { answer: { kind: 'gate', choice: 'approve' } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('answered');
    expect(body.routedSessionId).toBeTruthy();
    // The Interaction's OWN sessionId field (originating session — always null for an
    // adapter-raised gate) must stay untouched, not be overwritten by the routed session.
    expect(body.sessionId).toBeNull();

    const created = repo.getSession(body.routedSessionId);
    expect(created).toMatchObject({ projectId, sliceId });
    expect(runner.starts).toHaveLength(1);
    expect(runner.starts[0].opts.prompt).toEqual({ text: '[AI-DLC gate] affinity\napprove' });
  });

  it('routes to the slice\'s existing session instead of creating a new one', async () => {
    const s = (await call('POST', '/api/sessions', { projectId, sliceId, text: 'work on it' })).json();
    const gate = await pendingGate();

    const res = await call('POST', `/api/interactions/${gate.id}/answer`, { answer: { kind: 'gate', choice: 'reject', note: 'thiếu test' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().routedSessionId).toBe(s.id);
    expect(runner.last.sent.at(-1)).toEqual({ text: '[AI-DLC gate] affinity\nreject: thiếu test' });
  });

  it('answering twice returns 409 and does not send a second message to the (now-existing) session', async () => {
    const gate = await pendingGate();
    const first = await call('POST', `/api/interactions/${gate.id}/answer`, { answer: { kind: 'gate', choice: 'approve' } });
    expect(first.statusCode).toBe(200);
    expect(runner.starts).toHaveLength(1);
    // Just the one message the create carried — nothing routed a second time yet.
    expect(runner.last.sent).toHaveLength(1);

    const second = await call('POST', `/api/interactions/${gate.id}/answer`, { answer: { kind: 'gate', choice: 'approve' } });
    expect(second.statusCode).toBe(409);
    expect(runner.starts).toHaveLength(1); // no second session created
    // The vacuous version of this test only checked `starts`, which a regression could still
    // pass: a session for the slice now exists, so a buggy re-route on the rejected answer
    // would show up as a second `send` to it, not a second `start`. Assert on `sent` directly.
    expect(runner.last.sent).toHaveLength(1);
  });

  it('a routing failure still answers 200 with routeError set and no routedSessionId', async () => {
    const gate = await pendingGate();
    // Force routeGateAnswer's session-create to throw: with no existing session for the
    // slice, it calls sessions.create({ projectId, ... }), which throws AppError(404) once
    // the project row is gone.
    db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);

    const res = await call('POST', `/api/interactions/${gate.id}/answer`, { answer: { kind: 'gate', choice: 'approve' } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('answered');
    expect(body.routeError).toBe('Project not found');
    expect(body.routedSessionId).toBeUndefined();
    expect(runner.starts).toHaveLength(0);
  });

  it('leaves permission answers unrouted (no gate message sent, no session created)', async () => {
    const s = (await call('POST', '/api/sessions', { projectId, text: 'go' })).json();
    const { interaction } = broker.request({ projectId, sessionId: s.id, agentRef: 'main', payload: { kind: 'permission', toolName: 'Bash', input: {}, toolUseId: 't1' } });
    const res = await call('POST', `/api/interactions/${interaction.id}/answer`, { answer: { kind: 'permission', decision: 'allow' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().kind).toBe('permission');
    // The Interaction's own originating-session field, unrelated to gate routing (which never
    // runs for a permission kind) — and no routedSessionId is added for a non-gate answer.
    expect(res.json().sessionId).toBe(s.id);
    expect(res.json().routedSessionId).toBeUndefined();
    expect(runner.starts).toHaveLength(1); // only the original session create
    expect(runner.last.sent).toHaveLength(1); // just its initial prompt — no routed message appended
  });
});
