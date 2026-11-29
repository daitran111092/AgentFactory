import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { EventBus } from '../src/events/bus.ts';
import { McpLoginService } from '../src/mcp/login.ts';
import type { McpRemoteServer } from '../src/runner/mcpRemote.ts';

class FakeChild extends EventEmitter { exitCode: number | null = null; kill = vi.fn(); }
const URL1 = 'https://mcp.sentry.dev/mcp';
const server = (url = URL1): McpRemoteServer => ({ name: 'sentry', scope: 'project', url, login: { command: 'npx', args: ['-y', 'x'], env: { A: '1' } } });

let bus: EventBus, children: FakeChild[], spawn: any, onOk: ReturnType<typeof vi.fn>, seen: any[];
const make = (timeoutMs?: number) => new McpLoginService({ bus, onOk, spawn, timeoutMs });
beforeEach(() => {
  bus = new EventBus(new Repo(openDb(':memory:')));
  children = []; seen = []; onOk = vi.fn();
  bus.subscribe((e: any) => { if (e.t === 'mcp.login') seen.push(e); });
  spawn = vi.fn(() => { const c = new FakeChild(); children.push(c); return c; });
});
afterEach(() => { vi.useRealTimers(); });

describe('McpLoginService', () => {
  it('publishes running, then ok + onOk once on exit 0', () => {
    const s = make();
    expect(s.start(server())).toBe('running');
    expect(spawn).toHaveBeenCalledWith('npx', ['-y', 'x'], { env: { A: '1' }, stdio: 'ignore' });
    expect(s.state(URL1)).toEqual({ state: 'running' });
    children[0].emit('exit', 0, null);
    expect(seen.map((e) => e.state)).toEqual(['running', 'ok']);
    expect(s.state(URL1)).toEqual({ state: 'ok' });
    expect(onOk).toHaveBeenCalledTimes(1);
    expect(onOk).toHaveBeenCalledWith(URL1);
  });

  it('a second start while running spawns nothing', () => {
    const s = make();
    s.start(server());
    expect(s.start(server())).toBe('running');
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('exit 2 fails with the code; a new start spawns again', () => {
    const s = make();
    s.start(server());
    children[0].emit('exit', 2, null);
    expect(s.state(URL1)).toEqual({ state: 'failed', error: 'lỗi đăng nhập (mã 2)' });
    expect(seen.at(-1)).toMatchObject({ url: URL1, state: 'failed', error: 'lỗi đăng nhập (mã 2)' });
    expect(onOk).not.toHaveBeenCalled();
    s.start(server());
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('spawn error fails with its message, and the later exit does not override it', () => {
    const s = make();
    s.start(server());
    children[0].emit('error', new Error('spawn npx ENOENT'));
    children[0].emit('exit', null, null);
    expect(s.state(URL1)).toEqual({ state: 'failed', error: 'spawn npx ENOENT' });
    expect(onOk).not.toHaveBeenCalled();
  });

  it('times out: kills the child and fails', () => {
    vi.useFakeTimers();
    const s = make(1000);
    s.start(server());
    vi.advanceTimersByTime(1000);
    expect(children[0].kill).toHaveBeenCalled();
    expect(s.state(URL1)).toEqual({ state: 'failed', error: 'hết thời gian' });
  });

  it('state is null for an unknown url; shutdown kills running children', () => {
    const s = make();
    expect(s.state(URL1)).toBeNull();
    s.start(server());
    s.shutdown();
    expect(children[0].kill).toHaveBeenCalledWith('SIGTERM');
  });
});
