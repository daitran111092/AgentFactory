// Run by `pnpm test` (node:test). Covers the pure helpers behind release-local / start-stable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { busySessions, readLockFile, stableEnv, stableTag, startStable, stopStable, waitForIdle } from './stable-lib.mjs';

// A stand-in daemon in its own process: answers GET /api/state like factoryd (401 Unauthorized), prints its port.
async function fakeFactoryd() {
  const child = spawn(process.execPath, ['-e', `require('node:http').createServer((q, r) => { r.statusCode = 401;
    r.end(JSON.stringify({ error: 'Unauthorized' })); }).listen(0, '127.0.0.1', function () { console.log(this.address().port); });`]);
  const [chunk] = await once(child.stdout, 'data');
  return { child, port: Number(String(chunk).trim()) };
}
const exited = (child) => child.exitCode !== null || child.signalCode !== null;

test('stableEnv keeps only the basics plus the stable FACTORY_* settings', () => {
  const env = stableEnv({
    PATH: '/usr/bin', HOME: '/Users/me', USER: 'me', LOGNAME: 'me', SHELL: '/bin/zsh', LANG: 'vi_VN.UTF-8', TMPDIR: '/tmp/x', TERM: 'xterm',
    CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SSE_PORT: '1234', FAKE_CLAUDE_SCENARIO: '/x.json',
    FACTORY_PORT: '4871', FACTORY_DEV_ORIGINS: 'http://localhost:5173', FACTORY_CLAUDE_BIN: '/fake', AWS_SECRET: 's',
  }, { home: '/Users/me/.agent-factory', app: '/Users/me/.agent-factory/app' });
  assert.deepEqual(env, {
    PATH: '/usr/bin', HOME: '/Users/me', USER: 'me', LOGNAME: 'me', SHELL: '/bin/zsh', LANG: 'vi_VN.UTF-8', TMPDIR: '/tmp/x', TERM: 'xterm',
    FACTORY_DATA_DIR: '/Users/me/.agent-factory', FACTORY_PORT: '4870', FACTORY_UI_DIR: '/Users/me/.agent-factory/app/packages/ui/dist',
  });
});

test('stableEnv omits unset variables', () => {
  const env = stableEnv({ PATH: '/bin' }, { home: '/h', app: '/h/app' });
  assert.deepEqual(Object.keys(env).sort(), ['FACTORY_DATA_DIR', 'FACTORY_PORT', 'FACTORY_UI_DIR', 'PATH']);
});

test('stableTag includes seconds', () => {
  assert.equal(stableTag(new Date('2026-09-27T08:05:09.123Z')), 'stable-20260927080509');
  assert.match(stableTag(), /^stable-\d{14}$/);
});

test('readLockFile tolerates missing and corrupt files', () => {
  const d = mkdtempSync(join(tmpdir(), 'af-lock-'));
  const f = join(d, 'daemon.lock');
  assert.equal(readLockFile(f), null);
  writeFileSync(f, '{oops');
  assert.equal(readLockFile(f), null);
  writeFileSync(f, JSON.stringify({ pid: 'x', port: 1 }));
  assert.equal(readLockFile(f), null);
  writeFileSync(f, JSON.stringify({ pid: 42, port: 4870 }));
  assert.deepEqual(readLockFile(f), { pid: 42, port: 4870 });
});

test('busySessions lists only sessions with a turn in flight', () => {
  const sessions = [
    { id: 'a', title: 'A', state: 'running' }, { id: 'b', title: 'B', state: 'waiting' }, { id: 'c', title: 'C', state: 'new' },
    { id: 'd', title: 'D', state: 'idle' }, { id: 'e', title: 'E', state: 'suspended' }, { id: 'f', title: 'F', state: 'error' },
  ];
  assert.deepEqual(busySessions({ sessions }).map((s) => s.id), ['a', 'b', 'c']);
  assert.deepEqual(busySessions(null), []);
});

test('busySessions also waits for an idle session whose background subagents still run', () => {
  const sessions = [{ id: 'a', title: 'A', state: 'idle' }, { id: 'b', title: 'B', state: 'idle' }, { id: 'c', title: 'C', state: 'suspended' }];
  const agents = [
    { sessionId: 'a', ref: 'main', status: 'idle' }, { sessionId: 'a', ref: 'sub:t5', status: 'running' },
    { sessionId: 'b', ref: 'sub:t1', status: 'finished' },
    { sessionId: 'c', ref: 'sub:old', status: 'running' }, // a stale subagent of a dead session never blocks a release
  ];
  assert.deepEqual(busySessions({ sessions, agents }).map((s) => [s.id, s.state]), [['a', 'subagent']]);
});

test('busySessions: an idle session whose subagent handed back moments ago is about to resume', () => {
  const now = Date.parse('2026-10-03T10:40:22Z');
  const sessions = [{ id: 'a', title: 'A', state: 'idle' }, { id: 'b', title: 'B', state: 'idle' }];
  const agents = [
    { sessionId: 'a', ref: 'sub:t9', status: 'finished', updatedAt: '2026-10-03T10:40:16Z' }, // 6 s ago: main wakes up next
    { sessionId: 'b', ref: 'sub:t1', status: 'finished', updatedAt: '2026-10-03T10:30:00Z' }, // long done
  ];
  assert.deepEqual(busySessions({ sessions, agents }, now).map((s) => [s.id, s.state]), [['a', 'subagent']]);
  assert.deepEqual(busySessions({ sessions, agents }, now + 3 * 60_000), []);
});

test('waitForIdle polls until no turn is in flight', async () => {
  const snapshots = [
    { sessions: [{ id: 'a', title: 'A', state: 'running' }] },
    { sessions: [{ id: 'a', title: 'A', state: 'running' }] },
    // A blip of quiet between a subagent handing back and main's turn resuming is not idle yet.
    { sessions: [{ id: 'a', title: 'A', state: 'idle' }] },
    { sessions: [{ id: 'a', title: 'A', state: 'running' }] },
    { sessions: [{ id: 'a', title: 'A', state: 'idle' }] },
    { sessions: [{ id: 'a', title: 'A', state: 'idle' }] },
  ];
  let calls = 0; const lines = [];
  const ok = await waitForIdle({ getState: async () => snapshots[calls++], pollMs: 1, timeoutMs: 1000, log: (l) => lines.push(l) });
  assert.equal(ok, true);
  assert.equal(calls, 6);
  assert.match(lines[0], /A/);
});

test('waitForIdle gives up after the timeout', async () => {
  const ok = await waitForIdle({ getState: async () => ({ sessions: [{ id: 'a', title: 'A', state: 'running' }] }), pollMs: 1, timeoutMs: 20, log: () => {} });
  assert.equal(ok, false);
});

test('waitForIdle does not block when the daemon is unreachable', async () => {
  const ok = await waitForIdle({ getState: async () => null, pollMs: 1, timeoutMs: 1000, log: () => {} });
  assert.equal(ok, true);
});

test('stableEnv passes the gh auth/config variables through', () => {
  const env = stableEnv({ GH_TOKEN: 't', GH_HOST: 'h', GH_CONFIG_DIR: '/c', XDG_CONFIG_HOME: '/x' }, { home: '/h', app: '/h/app' });
  assert.deepEqual({ GH_TOKEN: env.GH_TOKEN, GH_HOST: env.GH_HOST, GH_CONFIG_DIR: env.GH_CONFIG_DIR, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME },
    { GH_TOKEN: 't', GH_HOST: 'h', GH_CONFIG_DIR: '/c', XDG_CONFIG_HOME: '/x' });
});

test('stopStable stops a factoryd still holding the port when daemon.lock is gone', async () => {
  const home = mkdtempSync(join(tmpdir(), 'af-home-'));
  const { child, port } = await fakeFactoryd();
  try {
    assert.equal(await stopStable(home, port, { service: { isInstalled: () => false } }), true);
    for (let i = 0; i < 50 && !exited(child); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(exited(child), 'the daemon without a lock file should have been stopped');
  } finally { child.kill('SIGKILL'); }
});

test('startStable refuses to start while another factoryd still holds the port', async () => {
  const home = mkdtempSync(join(tmpdir(), 'af-home-'));
  const { child, port } = await fakeFactoryd();
  try {
    await assert.rejects(startStable(home, join(home, 'app'), port, { service: { isInstalled: () => false } }), /4870|port|cổng/i);
  } finally { child.kill('SIGKILL'); }
});

test('stopStable throws when the daemon is still alive after SIGTERM (never returns true on a live old daemon)', async () => {
  const home = mkdtempSync(join(tmpdir(), 'af-home-'));
  const child = spawn(process.execPath, ['-e', `process.on('SIGTERM', () => {}); require('node:http').createServer((q, r) => { r.statusCode = 401;
    r.end(JSON.stringify({ error: 'Unauthorized' })); }).listen(0, '127.0.0.1', function () { console.log(this.address().port); });`]);
  const [chunk] = await once(child.stdout, 'data');
  const port = Number(String(chunk).trim());
  try {
    await assert.rejects(stopStable(home, port, { service: { isInstalled: () => false }, waitMs: 400 }), /chưa dừng/);
  } finally { child.kill('SIGKILL'); }
});
