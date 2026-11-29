import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { SessionDTO } from '@af/shared';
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
import { LineTracker } from '../../src/workflow/line-tracker.ts';
import { FakeRunner } from '../fake-runner.ts';

let app: FastifyInstance, watcherPool: WatcherPool, lines: LineTracker, claudeProjectsDir: string;
const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };

beforeEach(async () => {
  const repo = new Repo(openDb(':memory:'));
  const bus = new EventBus(repo);
  const broker = new Broker(repo, bus);
  const sessions = new SessionManager({ repo, bus, runner: new FakeRunner(), onExit: (id) => broker.cancelForSession(id) });
  const permissions = new PermissionService({ repo, broker, onWaiting: (s, w) => sessions.setWaiting(s, w), agentRefOf: (s, t) => sessions.agentRefOf(s, t) });
  const world = new WorldModel({ bus, broker, repo });
  watcherPool = new WatcherPool({ world, repo });
  const now = new Date().toISOString();
  const p = repo.upsertProject('/nonexistent');
  const s: SessionDTO = { id: 's1', projectId: p.id, sliceId: null, cwd: '/nonexistent', claudeSessionId: null, runner: 'cli', state: 'idle', title: 't',
    tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false, createdAt: now, updatedAt: now };
  repo.insertSession(s);
  repo.insertEvent({ t: 'message.user', sessionId: 's1', text: 'hi', imageCount: 0 }, now);
  lines = new LineTracker({ repo, bus, debounceMs: 0, watch: () => () => {} });
  lines.start();
  claudeProjectsDir = mkdtempSync(join(tmpdir(), 'af-claude-projects-'));
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: claudeProjectsDir }), uiDir: null };
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool, lines });
});

afterEach(async () => {
  lines.stop();
  await watcherPool.stopAll();
  await app.close();
  rmSync(claudeProjectsDir, { recursive: true, force: true });
});

describe('GET /api/sessions/:id/events', () => {
  it('omits line.* rows', async () => {
    lines.ensure('s1');
    const r = await app.inject({ method: 'GET', url: '/api/sessions/s1/events', headers: H });
    const types = (r.json() as { t: string }[]).map((e) => e.t);
    expect(types).toContain('message.user');
    expect(types.filter((t) => t.startsWith('line.'))).toEqual([]);
  });
});

describe('GET /api/sessions/:id/line', () => {
  it('returns the line, 404s unknown sessions, and /api/state carries lines', async () => {
    const ok = await app.inject({ method: 'GET', url: '/api/sessions/s1/line', headers: H });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().units[0].id).toBe('idea:0');
    expect((await app.inject({ method: 'GET', url: '/api/sessions/nope/line', headers: H })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/state', headers: H })).json().lines).toHaveLength(1);
  });
});
