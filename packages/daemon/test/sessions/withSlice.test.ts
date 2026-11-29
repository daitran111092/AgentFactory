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

let app: FastifyInstance, watcherPool: WatcherPool;
let root: string, claudeProjectsDir: string, projectId: string;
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
  claudeProjectsDir = mkdtempSync(join(tmpdir(), 'af-claude-projects-'));
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: claudeProjectsDir }), uiDir: null };
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool });

  root = mkdtempSync(join(tmpdir(), 'af-ses-'));
  mkdirSync(join(root, 'aidlc-docs'), { recursive: true });
  writeFileSync(join(root, 'aidlc-docs', 'aidlc-state.md'), '- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n');

  const p = await call('POST', '/api/projects', { root });
  projectId = p.json().id;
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

describe('POST /api/sessions with sliceId', () => {
  it('attaches sliceId when the slice belongs to the project', async () => {
    const sliceId = `${projectId}:SLICE-main`;
    const res = await call('POST', '/api/sessions', { projectId, text: 'hi', sliceId });
    expect(res.statusCode).toBe(201);
    const s = res.json();
    expect(s.sliceId).toBe(sliceId);
  });

  it('rejects sliceId that belongs to another project (400)', async () => {
    const res = await call('POST', '/api/sessions', { projectId, text: 'hi', sliceId: 'OTHER:SLICE-main' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('sliceId does not belong to project');
  });
});
