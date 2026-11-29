// Shared by release-local.mjs and start-stable.mjs: find, stop and start the stable daemon (port 4870).
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { bootout, bootstrap, isInstalled } from './service-lib.mjs';

export const STABLE_PORT = 4870;
export const stableHome = () => process.env.FACTORY_DATA_DIR ?? join(homedir(), '.agent-factory');
export const stableApp = (home) => join(home, 'app');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PASS_THROUGH = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR', 'TERM',
  // gh (CI status) auth and config
  'GH_TOKEN', 'GH_HOST', 'GH_CONFIG_DIR', 'XDG_CONFIG_HOME'];

/** Env for the stable daemon: the basics only — never CLAUDECODE, CLAUDE_CODE_*, FAKE_CLAUDE_* or dev FACTORY_* values. */
export function stableEnv(env, { home, app }) {
  const out = {};
  for (const k of PASS_THROUGH) if (env[k] !== undefined) out[k] = env[k];
  return { ...out, FACTORY_DATA_DIR: home, FACTORY_PORT: String(STABLE_PORT), FACTORY_UI_DIR: join(app, 'packages/ui/dist') };
}

/** `stable-YYYYMMDDHHMMSS` (UTC). */
export const stableTag = (d = new Date()) => `stable-${d.toISOString().slice(0, 19).replace(/[-:T]/g, '')}`;

/** Parsed daemon.lock, or null when missing/corrupt. */
export function readLockFile(file) {
  try {
    const cur = JSON.parse(readFileSync(file, 'utf8'));
    return typeof cur?.pid === 'number' && typeof cur?.port === 'number' ? { pid: cur.pid, port: cur.port } : null;
  } catch { return null; }
}

export function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** Same check as the daemon's lock: GET /api/state without a token answers 401 {error:'Unauthorized'}. */
export async function isFactoryd(port, timeoutMs = 1000) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/state`, { signal: AbortSignal.timeout(timeoutMs) });
    if (res.status !== 401) return false;
    return (await res.json().catch(() => null))?.error === 'Unauthorized';
  } catch { return false; }
}

/** The verified running stable daemon ({pid, port}) or null. */
export async function runningStable(home) {
  const lock = readLockFile(join(home, 'daemon.lock'));
  return lock && alive(lock.pid) && (await isFactoryd(lock.port)) ? lock : null;
}

/** Pid of the process listening on 127.0.0.1:`port` (via lsof), or null. */
export function listenerPid(port) {
  try {
    const pid = Number(execFileSync('lsof', ['-nP', '-t', `-iTCP@127.0.0.1:${port}`, '-sTCP:LISTEN'], { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString().trim().split('\n')[0]);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch { return null; }
}

/**
 * SIGTERM the stable daemon only if it is verified to be factoryd; waits up to 10 s for it to exit, else throws.
 * Falls back to whoever listens on the port when daemon.lock is gone: a daemon that lost its lock file (a second
 * instance judged it stale, then freed it on EADDRINUSE) still holds the port, and the new one could never start.
 */
export async function stopStable(home, port = STABLE_PORT, { service = { isInstalled, bootout }, waitMs = 10_000 } = {}) {
  if (service.isInstalled()) {                       // launchd owns the daemon: a plain SIGTERM would just be restarted
    console.log('Dừng dịch vụ launchd…');
    try { service.bootout(); } catch (e) {
      // Only "not loaded" is expected; anything else is worth seeing.
      if (!(e?.status === 3 || /No such process|Could not find|not found/i.test(`${e?.stderr ?? ''}${e?.message ?? ''}`))) console.warn(`launchctl bootout: ${e?.message}`);
    }
    for (let i = 0; i < 50 && await isFactoryd(port); i++) await sleep(200);
    // A daemon launchd does not own (started by hand before the service was installed) still holds the port: stop it below.
    if (!(await isFactoryd(port))) return true;
  }
  let cur = await runningStable(home);
  if (!cur && await isFactoryd(port)) {
    const pid = listenerPid(port);
    if (pid) cur = { pid, port };
  }
  if (!cur) return false;
  console.log(`Dừng daemon stable cũ (pid ${cur.pid})…`);
  try { process.kill(cur.pid, 'SIGTERM'); } catch { /* already gone */ }
  for (let i = 0; i < waitMs / 200 && alive(cur.pid); i++) await sleep(200);
  // Still up: returning true would let awaitStable / the readiness check accept the old daemon as the new one.
  if (alive(cur.pid) || await isFactoryd(port)) throw new Error(`Daemon stable cũ (pid ${cur.pid}) chưa dừng sau SIGTERM — dừng nó bằng tay rồi chạy lại.`);
  return true;
}

export const urlFor = (home, port = STABLE_PORT) => {
  const tokenFile = join(home, 'token');
  const t = existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8').trim() : '';
  return `http://127.0.0.1:${port}/?token=${t}`;
};

/** Opens a log file for appending, created (and kept) private to the user. */
export function openPrivateLog(file) {
  const fd = openSync(file, 'a', 0o600);
  chmodSync(file, 0o600);
  return fd;
}

/** Polls until the launchd-run daemon is up (lock pid alive + answers like factoryd); resolves with its URL. */
export async function awaitStable(home, port = STABLE_PORT, { isUp = isFactoryd, timeoutMs = 60_000, pollMs = 200 } = {}) {
  const deadline = Date.now() + timeoutMs;
  do {
    const lock = readLockFile(join(home, 'daemon.lock'));
    if (lock && alive(lock.pid) && (await isUp(port))) return urlFor(home, port);
    await sleep(pollMs);
  } while (Date.now() < deadline);
  throw new Error(`Daemon stable không sẵn sàng; xem ${join(home, 'daemon.log')}`);
}

/** Starts the stable daemon from `app` (detached, scrubbed env, log to daemon.log); resolves with its URL once it answers. */
export async function startStable(home, app, port = STABLE_PORT, { service = { isInstalled, bootstrap } } = {}) {
  const logFile = join(home, 'daemon.log');
  if (service.isInstalled()) {                       // launchd runs it (log: daemon.log via the plist); just load + wait
    service.bootstrap();
    return awaitStable(home, port);
  }
  // Otherwise the old daemon answers the readiness check below while the new one dies of EADDRINUSE: a fake success.
  if (await isFactoryd(port)) throw new Error(`Cổng ${port} vẫn do một daemon khác giữ (pid ${listenerPid(port) ?? '?'}) — dừng nó trước.`);
  const log = openPrivateLog(logFile);
  const child = spawn(process.execPath, ['--import', 'tsx', 'packages/daemon/src/main.ts'], {
    cwd: app, detached: true, stdio: ['ignore', log, log], env: stableEnv(process.env, { home, app }),
  });
  child.unref();
  for (let i = 0; i < 300; i++) {                                  // up to 60 s: a busy home can take > 15 s to come up
    await sleep(200);
    if (!alive(child.pid)) throw new Error(`Daemon stable đã thoát; xem ${logFile}`);
    if (readLockFile(join(home, 'daemon.lock'))?.pid === child.pid && (await isFactoryd(port))) return urlFor(home, port);
  }
  throw new Error(`Daemon stable không sẵn sàng; xem ${logFile}`);
}

/**
 * Sessions of a /api/state snapshot whose turn is still in flight — stopping the daemon now would lose that answer.
 * An idle session counts too while a background subagent of it still runs (SDD implementers run in the background:
 * main's turn ends, the subagent keeps working); it is reported with state 'subagent'. So does one whose subagent
 * handed back within HANDBACK_GRACE: main wakes up on that notification, sometimes 30 s later.
 */
const HANDBACK_GRACE = 2 * 60_000;
export const busySessions = (state, now = Date.now()) => {
  const sub = new Set((state?.agents ?? []).filter((a) => a.ref !== 'main'
    && (a.status === 'running' || now - Date.parse(a.updatedAt ?? '') < HANDBACK_GRACE)).map((a) => a.sessionId));
  return (state?.sessions ?? []).flatMap((s) => (s.state === 'new' || s.state === 'running' || s.state === 'waiting' ? [s]
    : s.state === 'idle' && sub.has(s.id) ? [{ ...s, state: 'subagent' }] : []));
};

/** /api/state of the stable daemon (with its token), or null when it does not answer. */
export async function fetchStableState(home, port = STABLE_PORT) {
  const tokenFile = join(home, 'token');
  if (!existsSync(tokenFile)) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/state`, {
      headers: { authorization: `Bearer ${readFileSync(tokenFile, 'utf8').trim()}` }, signal: AbortSignal.timeout(3000),
    });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

/** Waits until no session has a turn in flight. true = safe to stop (or daemon unreachable), false = timed out. */
export async function waitForIdle({ getState, pollMs = 5000, timeoutMs = 15 * 60_000, log = console.log, settle = 2 }) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  let quiet = 0;
  for (;;) {
    const busy = busySessions(await getState());
    // Idle on `settle` polls in a row: a subagent handing back leaves main idle for a moment before its turn resumes.
    if (!busy.length && ++quiet >= settle) return true;
    if (!busy.length) { await sleep(pollMs); continue; }
    quiet = 0;
    if (Date.now() >= deadline) return false;
    const names = busy.map((s) => `"${s.title}" (${s.state})`).join(', ');
    if (names !== last) log(`Chờ ${busy.length} session đang chạy xong trước khi dừng daemon: ${names}`);
    last = names;
    await sleep(pollMs);
  }
}
