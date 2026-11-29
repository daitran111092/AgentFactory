#!/usr/bin/env node
// Tags HEAD, stops the stable daemon, updates the stable clone in ~/.agent-factory/app, rebuilds the UI and starts it (port 4870).
// Re-spawns itself detached first, so running it from a session of the stable app cannot kill the release halfway.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { install, isInstalled } from './service-lib.mjs';
import { awaitStable, busySessions, fetchStableState, openPrivateLog, stableApp, stableHome, stableTag, startStable, stopStable, waitForIdle } from './stable-lib.mjs';

const repo = resolve(import.meta.dirname, '..');
const home = stableHome();
const app = stableApp(home);
const run = (cmd, args, cwd = repo) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });
const out = (cmd, args, cwd = repo) => execFileSync(cmd, args, { cwd }).toString().trim();

if (out('git', ['status', '--porcelain', '--untracked-files=no'])) {
  console.error('Commit hoặc stash thay đổi trước (working tree chưa sạch).');
  process.exit(1);
}

// Stopping the daemon kills every claude process: a turn still in flight would lose its answer. So wait for them
// (up to 15 min) unless AF_RELEASE_FORCE=1. A session that ran this command goes idle once its turn ends.
const force = process.env.AF_RELEASE_FORCE === '1';

if (process.env.AF_RELEASE_DETACHED !== '1') {
  mkdirSync(home, { recursive: true });
  const busy = force ? [] : busySessions(await fetchStableState(home));
  if (busy.length) console.log(`Có ${busy.length} session đang chạy — release sẽ chờ chúng xong rồi mới dừng daemon (AF_RELEASE_FORCE=1 để bỏ qua).`);
  const logFile = join(home, 'release.log');
  const log = openPrivateLog(logFile);
  const child = spawn(process.execPath, [import.meta.filename], {
    cwd: repo, detached: true, stdio: ['ignore', log, log], env: { ...process.env, AF_RELEASE_DETACHED: '1' },
  });
  child.unref();
  console.log(`Đang cài bản stable ở nền — xem ${logFile.replace(homedir(), '~')}`);
  process.exit(0);
}

try {
  console.log(`\n=== release-local ${new Date().toISOString()} ===`);
  if (!force && !(await waitForIdle({ getState: () => fetchStableState(home) }))) {
    throw new Error('vẫn còn session đang chạy sau 15 phút — huỷ release. Chờ chúng xong, hoặc chạy lại với AF_RELEASE_FORCE=1.');
  }
  const tag = stableTag();
  run('git', ['tag', tag]);
  // Stop first: reinstalling node_modules under a running daemon could break it mid-flight.
  await stopStable(home);
  if (!existsSync(app)) run('git', ['clone', '--no-checkout', repo, app], home);
  run('git', ['fetch', '--tags', repo], app);
  run('git', ['checkout', '-f', tag], app);
  run('pnpm', ['install', '--frozen-lockfile'], app);
  run('pnpm', ['--filter', '@af/ui', 'build'], app);
  let url;
  if (isInstalled()) {                               // re-write the plist each release (new node/PATH); install() loads it
    await install({ home, app });                    // bootstraps → RunAtLoad starts the new daemon
    url = await awaitStable(home);
  } else url = await startStable(home, app);
  console.log(`Stable ${tag} đang chạy: ${url}`);
} catch (err) {
  console.error(`Release thất bại: ${err.message}`);
  process.exit(1);
}
