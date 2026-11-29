import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
import { AgentTracker } from '../../src/agents/tracker.ts';

let app: FastifyInstance, watcherPool: WatcherPool;
let root: string, claudeProjectsDir: string;
const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };

beforeEach(async () => {
  const repo = new Repo(openDb(':memory:'));
  const bus = new EventBus(repo);
  const broker = new Broker(repo, bus);
  const runner = new FakeRunner();
  const sessions = new SessionManager({ repo, bus, runner, onExit: (id) => broker.cancelForSession(id) });
  const permissions = new PermissionService({ repo, broker, onWaiting: (s, w) => sessions.setWaiting(s, w), agentRefOf: (s, t) => sessions.agentRefOf(s, t) });
  const world = new WorldModel({ bus, broker, repo });
  watcherPool = new WatcherPool({ world, repo });
  const agents = new AgentTracker({ repo, bus });
  agents.start();
  claudeProjectsDir = mkdtempSync(join(tmpdir(), 'af-claude-projects-'));
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: claudeProjectsDir }), uiDir: null };
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool, agents });

  root = mkdtempSync(join(tmpdir(), 'af-snap-'));
  mkdirSync(join(root, 'aidlc-docs'), { recursive: true });
  writeFileSync(join(root, 'aidlc-docs', 'aidlc-state.md'), '- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n');
});

afterEach(async () => {
  await watcherPool.stopAll();
  await app.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(claudeProjectsDir, { recursive: true, force: true });
});

const call = (method: 'GET' | 'POST', url: string, payload?: unknown, headers: Record<string, string> = H) =>
  app.inject({ method, url, payload: payload as any, headers });

describe('GET /api/state', () => {
  it('includes slices and interactions', async () => {
    await call('POST', '/api/projects', { root });
    const res = await call('GET', '/api/state');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.slices).toHaveLength(1);
    expect(body.slices[0].localId).toBe('SLICE-main');
    expect(Array.isArray(body.interactions)).toBe(true);
  });

  it('includes units and the agent projection', async () => {
    mkdirSync(join(root, 'aidlc-docs', 'construction', 'UNIT-A'), { recursive: true });
    const p = (await call('POST', '/api/projects', { root })).json();
    const s = (await call('POST', '/api/sessions', { projectId: p.id, text: 'hello' })).json();
    const body = (await call('GET', '/api/state')).json();
    expect(body.units.map((u: { title: string }) => u.title)).toEqual(['UNIT-A']);
    expect(body.agents).toContainEqual(expect.objectContaining({ sessionId: s.id, ref: 'main', description: 'hello', status: 'running' }));
  });
});
