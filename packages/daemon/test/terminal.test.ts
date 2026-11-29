import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { FastifyInstance } from 'fastify';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { EventBus } from '../src/events/bus.ts';
import { Broker } from '../src/interactions/broker.ts';
import { PermissionService } from '../src/interactions/permission.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { buildServer } from '../src/http/server.ts';
import { loadConfig } from '../src/config.ts';
import { WorldModel } from '../src/world/model.ts';
import { WatcherPool } from '../src/watch/watcher.ts';
import { FakeRunner } from './fake-runner.ts';
import { tmpDir } from './helpers.ts';

const TOKEN = 'secret';
const HOST = '127.0.0.1:4870';
let app: FastifyInstance, watcherPool: WatcherPool, port: number;

beforeEach(async () => {
  const repo = new Repo(openDb(':memory:'));
  const bus = new EventBus(repo);
  const broker = new Broker(repo, bus);
  const runner = new FakeRunner();
  const sessions = new SessionManager({ repo, bus, runner, onExit: (id) => broker.cancelForSession(id) });
  const permissions = new PermissionService({ repo, broker, onWaiting: (s, w) => sessions.setWaiting(s, w), agentRefOf: (s, t) => sessions.agentRefOf(s, t) });
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir() }), uiDir: null };
  const world = new WorldModel({ bus, broker, repo });
  watcherPool = new WatcherPool({ world, repo });
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool });
  await app.listen({ host: '127.0.0.1', port: 0 });
  port = (app.server.address() as { port: number }).port;
});
afterEach(async () => { await watcherPool.stopAll(); await app.close(); });

type Frame = { data?: string; exit?: { code: number | null; signal: unknown }; error?: string };

const openSock = (query = `?token=${TOKEN}`) =>
  new WebSocket(`ws://127.0.0.1:${port}/api/terminal/ws${query}`, { headers: { host: HOST } });

const openAndInit = async (cwd?: string): Promise<{ ws: WebSocket; frames: Frame[]; waitFor: (pred: (text: string) => boolean) => Promise<string> }> => {
  const ws = openSock();
  const frames: Frame[] = [];
  let buffer = '';
  const waiters: { pred: (t: string) => boolean; resolve(t: string): void }[] = [];
  ws.on('message', (m) => {
    const frame: Frame = JSON.parse(String(m));
    frames.push(frame);
    if (typeof frame.data === 'string') {
      buffer += frame.data;
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(buffer)) { waiters[i].resolve(buffer); waiters.splice(i, 1); }
      }
    }
  });
  const waitFor = (pred: (text: string) => boolean) => new Promise<string>((resolve, reject) => {
    if (pred(buffer)) return resolve(buffer);
    const timer = setTimeout(() => reject(new Error(`timed out; buffer=${JSON.stringify(buffer).slice(0, 200)}`)), 5000);
    waiters.push({ pred: (t) => { if (pred(t)) { clearTimeout(timer); return true; } return false; }, resolve });
  });
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify({ init: { cwd, cols: 80, rows: 24 } }));
  return { ws, frames, waitFor };
};

describe('terminal WS (PTY)', () => {
  it('spawns a shell and roundtrips a command via `{data}` frames', async () => {
    const dir = tmpDir('af-pty-');
    const { ws, waitFor } = await openAndInit(dir);
    ws.send(JSON.stringify({ data: 'echo xterm-ok\r' }));
    const out = await waitFor((t) => t.includes('xterm-ok'));
    expect(out).toContain('xterm-ok');
    ws.send(JSON.stringify({ close: true }));
    await new Promise((r) => ws.on('close', r));
  }, 15_000);

  it('accepts resize frames without erroring', async () => {
    const { ws, frames, waitFor } = await openAndInit();
    // Wait for the initial prompt before resizing — some shells emit nothing until init completes.
    await waitFor((t) => t.length > 0);
    ws.send(JSON.stringify({ resize: { cols: 120, rows: 40 } }));
    await new Promise((r) => setTimeout(r, 100));
    expect(frames.some((f) => typeof f.error === 'string')).toBe(false);
    ws.send(JSON.stringify({ close: true }));
    await new Promise((r) => ws.on('close', r));
  }, 10_000);

  it('refuses `data` or `resize` before init', async () => {
    const ws = openSock();
    const frames: Frame[] = [];
    ws.on('message', (m) => frames.push(JSON.parse(String(m))));
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ data: 'echo nope\r' }));
    await new Promise((r) => setTimeout(r, 100));
    expect(frames.some((f) => f.error === 'send init first')).toBe(true);
    ws.close();
  });

  it('refuses a second init on the same socket', async () => {
    const { ws, frames, waitFor } = await openAndInit();
    await waitFor((t) => t.length > 0);
    ws.send(JSON.stringify({ init: { cols: 80, rows: 24 } }));
    await new Promise((r) => setTimeout(r, 100));
    expect(frames.some((f) => f.error === 'already initialized')).toBe(true);
    ws.send(JSON.stringify({ close: true }));
    await new Promise((r) => ws.on('close', r));
  }, 10_000);

  it('rejects malformed JSON and non-object frames', async () => {
    const ws = openSock();
    const frames: Frame[] = [];
    ws.on('message', (m) => frames.push(JSON.parse(String(m))));
    await new Promise((r) => ws.on('open', r));
    ws.send('not json');
    ws.send(JSON.stringify(['array']));
    await new Promise((r) => setTimeout(r, 100));
    const errors = frames.filter((f) => typeof f.error === 'string').map((f) => f.error);
    expect(errors).toContain('invalid JSON');
    expect(errors).toContain('frame must be an object');
    ws.close();
  });

  it('rejects an unauthenticated connection with 401', async () => {
    const ws = openSock(''); // no token
    const code = await new Promise<number | undefined>((r) =>
      ws.on('unexpected-response', (_req, res) => r(res.statusCode)));
    expect(code).toBe(401);
  });
});
