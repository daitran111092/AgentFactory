// launchd LaunchAgent (auto-start at login, restart on crash) + the "Agent Factory.app" Dock launcher. macOS only.
// Side effects go through injectable `exec` / path / uid options so tests never touch the real launchctl or home.
import { execFileSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { STABLE_PORT, openPrivateLog, stableEnv, stopStable } from './stable-lib.mjs';

export const LABEL = 'dev.agent-factory.app';
export const plistPath = (home = homedir()) => join(home, 'Library/LaunchAgents', `${LABEL}.plist`);
export const launcherPath = (home = homedir()) => join(home, 'Applications', 'Agent Factory.app');
// A Safari Web App (File › Add to Dock) saved under the launcher's name: the user's, never overwritten or removed.
export const isSafariWebApp = (appPath) => {
  try { return readFileSync(join(appPath, 'Contents', 'Info.plist')).includes('com.apple.Safari.WebApp'); } catch { return false; }
};
const uid = () => process.getuid?.() ?? Number(execFileSync('id', ['-u']).toString().trim());
const defaultExec = (cmd, args) => execFileSync(cmd, args, { stdio: 'pipe' }).toString();

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const str = (s) => `<string>${esc(s)}</string>`;

/**
 * LaunchAgent plist. AbandonProcessGroup is true on purpose: release:local is often run from inside a session, which is
 * a descendant of the daemon, and without it `bootout` would kill every process in the daemon's group — the release
 * itself included — halfway through.
 */
export function renderPlist({ node, app, env, log }) {
  const envXml = Object.entries(env).map(([k, v]) => `    <key>${esc(k)}</key>\n    ${str(v)}`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${str(LABEL)}
  <key>ProgramArguments</key>
  <array>
    ${str(node)}
    ${str('--import')}
    ${str('tsx')}
    ${str('packages/daemon/src/main.ts')}
  </array>
  <key>WorkingDirectory</key>
  ${str(app)}
  <key>EnvironmentVariables</key>
  <dict>
${envXml}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>AbandonProcessGroup</key>
  <true/>
  <key>StandardOutPath</key>
  ${str(log)}
  <key>StandardErrorPath</key>
  ${str(log)}
</dict>
</plist>
`;
}

export const isInstalled = (home = homedir()) => existsSync(plistPath(home));

/** The stable clone is built (same check as start-stable.mjs): launchd would otherwise restart a broken daemon forever. */
export const appReady = (app) => existsSync(join(app, 'packages/daemon/src/main.ts')) && existsSync(join(app, 'packages/ui/dist/index.html'));
const NOT_BUILT = 'Chưa cài bản stable — chạy pnpm release:local';

const asq = (v) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/**
 * AppleScript of the Dock app: start the service if the port does not answer (401 = daemon up), then open the UI with
 * the token from the stable home (same URL as urlFor() in stable-lib). kickstart fails when the job is unloaded → bootstrap.
 */
export function launcherScript(port = STABLE_PORT, { tokenFile = join(homedir(), '.agent-factory', 'token'), plist = plistPath() } = {}) {
  const url = `http://127.0.0.1:${port}`;
  return `on isUp()
  try
    return (do shell script "curl -s --max-time 2 -o /dev/null -w '%{http_code}' ${url}/api/state") is "401"
  on error
    return false
  end try
end isUp

if not isUp() then
  set uid to do shell script "id -u"
  try
    do shell script "launchctl kickstart gui/" & uid & "/${LABEL}"
  on error
    try
      do shell script "launchctl bootstrap gui/" & uid & " " & quoted form of "${asq(plist)}"
    end try
  end try
  repeat 30 times
    if isUp() then exit repeat
    delay 1
  end repeat
end if
set tok to ""
try
  set tok to do shell script "cat " & quoted form of "${asq(tokenFile)}"
end try
open location "${url}/?token=" & tok
`;
}

/** Builds the Dock launcher, stops the running daemon, writes the plist and (re)loads the LaunchAgent. */
export async function install({ home, app, userHome = homedir(), exec = defaultExec, node = process.execPath,
  pathEnv = process.env.PATH, env = process.env, userId = uid(), port = STABLE_PORT, platform = process.platform,
  stop = (h) => stopStable(h, port) } = {}) {
  if (platform !== 'darwin') throw new Error('Dịch vụ launchd chỉ có trên macOS.');
  if (!appReady(app)) throw new Error(NOT_BUILT);
  const plist = plistPath(userHome);
  mkdirSync(home, { recursive: true });
  const apps = join(userHome, 'Applications');
  mkdirSync(apps, { recursive: true });
  const appPath = launcherPath(userHome);
  if (isSafariWebApp(appPath)) {
    console.log(`Giữ nguyên ${appPath}: đó là Safari Web App, không ghi đè bằng launcher.`);
  } else {
    rmSync(appPath, { recursive: true, force: true });
    const src = join(home, 'launcher.applescript');
    writeFileSync(src, launcherScript(port, { tokenFile: join(home, 'token'), plist }));
    exec('osacompile', ['-o', appPath, src]);
    rmSync(src, { force: true });
  }
  closeSync(openPrivateLog(join(home, 'daemon.log')));   // launchd would create it 0644
  // Stop before the plist exists on a first install: stopStable then SIGTERMs a hand-started daemon right away
  // instead of booting out a job launchd never had and waiting on the port.
  await stop(home);                                       // bootout, or SIGTERM a hand-started daemon still holding the port
  mkdirSync(dirname(plist), { recursive: true });
  const e = { ...stableEnv(env, { home, app }), ...(pathEnv ? { PATH: pathEnv } : {}) };
  writeFileSync(plist, renderPlist({ node, app, env: e, log: join(home, 'daemon.log') }), { mode: 0o644 });
  chmodSync(plist, 0o644);
  try { exec('launchctl', ['bootout', `gui/${userId}/${LABEL}`]); } catch { /* not loaded */ }
  exec('launchctl', ['bootstrap', `gui/${userId}`, plist]);
}

/**
 * service:install entry. Installing stops the daemon — and with it every claude process, including the session that
 * may be running this command — so the first run only re-spawns itself detached (like release:local) and exits 0.
 * The detached child (SERVICE_INSTALL_DETACHED=1) waits for running sessions (unless AF_RELEASE_FORCE=1), then installs.
 * Returns the exit code.
 */
export async function serviceInstall({ home, app, env = process.env, platform = process.platform, detach, waitIdle,
  doInstall, log = console.log, err = console.error }) {
  if (platform !== 'darwin') { err('Dịch vụ launchd chỉ có trên macOS.'); return 1; }
  if (!appReady(app)) { err(NOT_BUILT); return 1; }
  if (env.SERVICE_INSTALL_DETACHED !== '1') {
    mkdirSync(home, { recursive: true });
    const logFile = join(home, 'service-install.log');
    detach(logFile);
    log(`Đang cài dịch vụ ở nền (chờ các session đang chạy xong) — xem ${logFile.replace(homedir(), '~')}`);
    return 0;
  }
  log(`\n=== service-install ${new Date().toISOString()} ===`);
  if (env.AF_RELEASE_FORCE !== '1' && !(await waitIdle())) {
    err('Vẫn còn session đang chạy sau 15 phút — huỷ cài dịch vụ. Chờ chúng xong, hoặc chạy lại với AF_RELEASE_FORCE=1.');
    return 1;
  }
  try {
    await doInstall();
    log('Đã cài dịch vụ dev.agent-factory.app và ~/Applications/Agent Factory.app (kéo vào Dock).');
    return 0;
  } catch (e) { err(e.message); return 1; }
}

/** Unloads the LaunchAgent and removes the plist and the Dock launcher. */
export async function uninstall({ userHome = homedir(), exec = defaultExec, userId = uid() } = {}) {
  try { exec('launchctl', ['bootout', `gui/${userId}/${LABEL}`]); } catch { /* not loaded */ }
  rmSync(plistPath(userHome), { force: true });
  if (!isSafariWebApp(launcherPath(userHome))) rmSync(launcherPath(userHome), { recursive: true, force: true });
}

export function kick({ exec = defaultExec, userId = uid() } = {}) {
  exec('launchctl', ['kickstart', '-k', `gui/${userId}/${LABEL}`]);
}
export function bootout({ exec = defaultExec, userId = uid() } = {}) {
  exec('launchctl', ['bootout', `gui/${userId}/${LABEL}`]);
}
/** (Re)load the agent from the existing plist; falls back to kickstart -k when it is already loaded. */
export function bootstrap({ userHome = homedir(), exec = defaultExec, userId = uid() } = {}) {
  try { exec('launchctl', ['bootstrap', `gui/${userId}`, plistPath(userHome)]); } catch { kick({ exec, userId }); }
}
