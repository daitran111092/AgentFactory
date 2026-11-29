// node:test — launchd service helpers, exercised with fake exec and temp dirs only (never the real launchctl / home).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LABEL, appReady, bootout, bootstrap, install, isInstalled, kick, launcherScript, plistPath, renderPlist, serviceInstall, uninstall } from './service-lib.mjs';
import { awaitStable, stopStable } from './stable-lib.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'af-svc-'));
const fakeExec = (calls, fail = () => false) => (cmd, args) => { calls.push([cmd, ...args]); if (fail(cmd, args)) throw new Error('boom'); return ''; };
/** A stable home with a built app (daemon entry + UI bundle), like release:local leaves it. */
const builtApp = () => {
  const home = tmp(); const app = join(home, 'app');
  mkdirSync(join(app, 'packages/daemon/src'), { recursive: true }); mkdirSync(join(app, 'packages/ui/dist'), { recursive: true });
  writeFileSync(join(app, 'packages/daemon/src/main.ts'), ''); writeFileSync(join(app, 'packages/ui/dist/index.html'), '');
  return { home, app };
};

test('renderPlist has the launchd keys and values', () => {
  const x = renderPlist({ node: '/usr/bin/node', app: '/h/app', env: { PATH: '/usr/bin:/bin', FACTORY_PORT: '4870' }, log: '/h/daemon.log' });
  assert.match(x, /<key>ProgramArguments<\/key>\s*<array>\s*<string>\/usr\/bin\/node<\/string>\s*<string>--import<\/string>\s*<string>tsx<\/string>\s*<string>packages\/daemon\/src\/main.ts<\/string>\s*<\/array>/);
  assert.match(x, /<key>WorkingDirectory<\/key>\s*<string>\/h\/app<\/string>/);
  assert.match(x, /<key>PATH<\/key>\s*<string>\/usr\/bin:\/bin<\/string>/);
  assert.match(x, /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>/);
  assert.match(x, /<key>ThrottleInterval<\/key>\s*<integer>10<\/integer>/);
  assert.match(x, /<key>AbandonProcessGroup<\/key>\s*<true\/>/);
  assert.match(x, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(x, /<key>StandardOutPath<\/key>\s*<string>\/h\/daemon.log<\/string>/);
  assert.match(x, /<key>StandardErrorPath<\/key>\s*<string>\/h\/daemon.log<\/string>/);
  assert.match(x, new RegExp(`<key>Label</key>\\s*<string>${LABEL}</string>`));
});

test('renderPlist XML-escapes paths with & and spaces', () => {
  const x = renderPlist({ node: '/n', app: '/Users/A & B/my app', env: { PATH: '/a&b' }, log: '/L & M/d.log' });
  assert.match(x, /<string>\/Users\/A &amp; B\/my app<\/string>/);
  assert.match(x, /<string>\/a&amp;b<\/string>/);
  assert.match(x, /<string>\/L &amp; M\/d.log<\/string>/);
  assert.doesNotMatch(x, /A & B/);
});

test('launcherScript checks the port, kickstarts the service and opens the URL', () => {
  const s = launcherScript(4870);
  assert.match(s, /http:\/\/127\.0\.0\.1:4870/);
  assert.match(s, /launchctl kickstart/);
  assert.match(s, /401/);
  assert.match(s, /id -u/);
  assert.match(s, /repeat 30 times/);
});

test('a Safari Web App saved as the launcher is neither overwritten nor removed', async () => {
  const userHome = tmp(); const { home, app } = builtApp(); const calls = [];
  const contents = join(userHome, 'Applications', 'Agent Factory.app', 'Contents');
  mkdirSync(contents, { recursive: true });
  writeFileSync(join(contents, 'Info.plist'), '<plist><dict><key>CFBundleIdentifier</key><string>com.apple.Safari.WebApp.ABC</string></dict></plist>');
  await install({ home, app, userHome, exec: fakeExec(calls), node: '/n', pathEnv: '/p', env: {}, userId: 501, platform: 'darwin', stop: async () => {} });
  assert.equal(calls.some((c) => c[0] === 'osacompile'), false);
  assert.match(readFileSync(join(contents, 'Info.plist'), 'utf8'), /Safari\.WebApp/);
  await uninstall({ userHome, exec: fakeExec([]), userId: 501 });
  assert.ok(existsSync(join(contents, 'Info.plist')));
});

test('install writes a 0644 plist, bootout+bootstrap and osacompile; uninstall reverses it', async () => {
  const userHome = tmp(); const { home, app } = builtApp(); const calls = [];
  const plist = plistPath(userHome);
  // The plist is written after stop(): stopStable must not take a hand-started daemon for a launchd one.
  await install({ home, app, userHome, exec: fakeExec(calls, (c, a) => a[0] === 'bootout'), node: '/n', pathEnv: '/p', env: { PATH: '/x' }, userId: 501, platform: 'darwin',
    stop: async () => { calls.push(['stop', existsSync(plist)]); } });
  assert.ok(isInstalled(userHome));
  assert.equal(statSync(plist).mode & 0o777, 0o644);
  assert.match(readFileSync(plist, 'utf8'), /<key>PATH<\/key>\s*<string>\/p<\/string>/);
  assert.equal(calls[0][0], 'osacompile');                      // launcher first, then stop → bootout → bootstrap
  assert.equal(calls[0][2], join(userHome, 'Applications', 'Agent Factory.app'));
  assert.deepEqual(calls.slice(1), [['stop', false], ['launchctl', 'bootout', `gui/501/${LABEL}`], ['launchctl', 'bootstrap', 'gui/501', plist]]);
  assert.equal(statSync(join(home, 'daemon.log')).mode & 0o777, 0o600);
  calls.length = 0;
  await uninstall({ userHome, exec: fakeExec(calls), userId: 501 });
  assert.equal(existsSync(plist), false);
  assert.equal(existsSync(join(userHome, 'Applications', 'Agent Factory.app')), false);
  assert.deepEqual(calls, [['launchctl', 'bootout', `gui/501/${LABEL}`]]);
});

test('install refuses when the stable app is not built (daemon entry or UI bundle missing)', async () => {
  const { home, app } = builtApp(); const calls = [];
  assert.equal(appReady(app), true);
  rmSync(join(app, 'packages/ui/dist/index.html'));
  assert.equal(appReady(app), false);
  await assert.rejects(install({ home, app, userHome: tmp(), exec: fakeExec(calls), userId: 1, platform: 'darwin', stop: async () => { calls.push(['stop']); } }), /release:local/);
  assert.deepEqual(calls, []);
  assert.equal(appReady(join(tmp(), 'nope')), false);
});

test('serviceInstall re-spawns itself detached with a log under the stable home, then exits 0', async () => {
  const { home, app } = builtApp(); const lines = []; const detached = []; let installed = 0;
  const code = await serviceInstall({ home, app, env: {}, platform: 'darwin', log: (l) => lines.push(l), err: (l) => lines.push(l),
    detach: (logFile) => detached.push(logFile), waitIdle: async () => true, doInstall: async () => { installed++; } });
  assert.equal(code, 0);
  assert.deepEqual(detached, [join(home, 'service-install.log')]);
  assert.equal(installed, 0);
  assert.match(lines.join('\n'), /service-install\.log/);
});

test('serviceInstall (detached child) waits for running sessions before installing; gives up after the timeout', async () => {
  const { home, app } = builtApp(); const order = [];
  const env = { SERVICE_INSTALL_DETACHED: '1' };
  const run = (idle, e = env) => serviceInstall({ home, app, env: e, platform: 'darwin', log: () => {}, err: (l) => order.push(['err', l]),
    detach: () => order.push(['detach']), waitIdle: async () => { order.push(['wait']); return idle; }, doInstall: async () => { order.push(['install']); } });
  assert.equal(await run(true), 0);
  assert.deepEqual(order, [['wait'], ['install']]);
  order.length = 0;
  assert.equal(await run(false), 1);
  assert.equal(order[0][0], 'wait'); assert.equal(order[1][0], 'err'); assert.equal(order.length, 2);
  order.length = 0;
  assert.equal(await run(false, { ...env, AF_RELEASE_FORCE: '1' }), 0);   // forced: no wait
  assert.deepEqual(order, [['install']]);
});

test('serviceInstall refuses up front when the app is not built, and off macOS', async () => {
  const home = tmp(); const errs = []; let detached = 0;
  const opts = { home, app: join(home, 'app'), env: {}, log: () => {}, err: (l) => errs.push(l), detach: () => { detached++; }, waitIdle: async () => true, doInstall: async () => {} };
  assert.equal(await serviceInstall({ ...opts, platform: 'darwin' }), 1);
  assert.match(errs[0], /release:local/);
  assert.equal(await serviceInstall({ ...builtApp(), ...opts, app: builtApp().app, platform: 'linux' }), 1);
  assert.match(errs[1], /macOS/);
  assert.equal(detached, 0);
});

test('install refuses on non-darwin', async () => {
  await assert.rejects(install({ home: tmp(), app: '/a', userHome: tmp(), exec: fakeExec([]), platform: 'linux' }), /macOS/);
});

test('kick, bootout and bootstrap build the launchctl calls', () => {
  const calls = [];
  const exec = fakeExec(calls);
  kick({ exec, userId: 7 }); bootout({ exec, userId: 7 });
  assert.deepEqual(calls, [['launchctl', 'kickstart', '-k', `gui/7/${LABEL}`], ['launchctl', 'bootout', `gui/7/${LABEL}`]]);
  calls.length = 0;
  bootstrap({ userHome: '/u', exec: fakeExec(calls, (c, a) => a[0] === 'bootstrap'), userId: 7 });
  assert.deepEqual(calls.map((c) => c[1]), ['bootstrap', 'kickstart']);
});

test('stopStable boots the service out instead of signalling when installed', async () => {
  let booted = 0;
  const ok = await stopStable(tmp(), 1, { service: { isInstalled: () => true, bootout: () => { booted++; } } });
  assert.equal(ok, true);
  assert.equal(booted, 1);
});

test('launcherScript opens the URL with the token, times curl out and falls back to bootstrap', () => {
  const s = launcherScript(4870, { tokenFile: '/h/.agent-factory/token', plist: '/u/Library/LaunchAgents/x.plist' });
  assert.match(s, /cat " & quoted form of "\/h\/\.agent-factory\/token"/);
  assert.match(s, /open location "http:\/\/127\.0\.0\.1:4870\/\?token=" & tok/);
  assert.match(s, /curl -s --max-time 2/);
  assert.match(s, /launchctl bootstrap gui\/" & uid & " " & quoted form of "\/u\/Library\/LaunchAgents\/x\.plist"/);
});

test('awaitStable succeeds as soon as the launchd-run daemon answers (no port-held pre-check)', async () => {
  const home = tmp();
  writeFileSync(join(home, 'daemon.lock'), JSON.stringify({ pid: process.pid, port: 4870 }));
  const url = await awaitStable(home, 4870, { isUp: async () => true, timeoutMs: 1000, pollMs: 1 });
  assert.match(url, /^http:\/\/127\.0\.0\.1:4870\/\?token=/);
  await assert.rejects(awaitStable(tmp(), 4870, { isUp: async () => true, timeoutMs: 20, pollMs: 1 }), /không sẵn sàng/);
});

test('stopStable falls through to SIGTERM when the port is still held after bootout (daemon not owned by launchd)', async () => {
  const home = tmp();
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const child = spawn(process.execPath, ['-e', `require('node:http').createServer((q, r) => { r.statusCode = 401;
    r.end(JSON.stringify({ error: 'Unauthorized' })); }).listen(0, '127.0.0.1', function () { console.log(this.address().port); });`]);
  const [chunk] = await once(child.stdout, 'data');
  const port = Number(String(chunk).trim());
  try {
    let booted = 0;
    assert.equal(await stopStable(home, port, { service: { isInstalled: () => true, bootout: () => { booted++; } } }), true);
    for (let i = 0; i < 50 && child.exitCode === null && child.signalCode === null; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(booted, 1);
    assert.ok(child.exitCode !== null || child.signalCode !== null, 'the hand-started daemon should have been stopped');
  } finally { child.kill('SIGKILL'); }
});
