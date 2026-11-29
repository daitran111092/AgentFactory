import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { isExternalUrl, loginShellPath, logFile, readyUrl, stablePort } from './support.ts';

const READY_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 8_000;

let daemon: ChildProcess | null = null;
let appUrl = '';
let win: BrowserWindow | null = null;
let quitting = false;

/** Packaged: the app's resources folder. From a checkout (`pnpm desktop`): the build output. */
const resource = (name: string) => (app.isPackaged ? join(process.resourcesPath, name) : resolve(__dirname, name));

function startDaemon(path: string, port: number, dataDir: string): Promise<string> {
  const log = createWriteStream(logFile(app.getPath('userData')), { flags: 'a' });
  const child = spawn(process.execPath, [join(resource('daemon'), 'main.mjs')], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
    env: {
      ...process.env, PATH: path, ELECTRON_RUN_AS_NODE: '1',
      FACTORY_PORT: String(port), FACTORY_DATA_DIR: dataDir, FACTORY_UI_DIR: resource('ui'),
      FACTORY_BRIDGE_ENTRY: join(resource('daemon'), 'permission-bridge.mjs'),
    },
  });
  daemon = child;
  return new Promise((done, fail) => {
    let out = '';
    const timer = setTimeout(() => fail(new Error('daemon did not start in time')), READY_TIMEOUT_MS);
    child.stdout!.on('data', (d: Buffer) => {
      log.write(d);
      out += d.toString();
      const url = readyUrl(out);
      if (url) { clearTimeout(timer); done(url); }
    });
    child.stderr!.on('data', (d: Buffer) => log.write(d));
    child.on('error', (err) => { clearTimeout(timer); fail(err); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      daemon = null;
      fail(new Error(`daemon exited (code ${code})`)); // no-op once ready
      if (quitting) return;
      dialog.showErrorBox('Agent Factory đã dừng', `Tiến trình nền thoát bất thường (code ${code}). Xem log tại:\n${logFile(app.getPath('userData'))}`);
      app.exit(1);
    });
  });
}

/** The daemon stops its claude processes first, which can take seconds; force it only after that. */
function stopDaemon(): Promise<void> {
  const child = daemon;
  if (!child) return Promise.resolve();
  return new Promise((done) => {
    const timer = setTimeout(() => { child.kill(); done(); }, STOP_TIMEOUT_MS);
    child.once('exit', () => { clearTimeout(timer); done(); });
    if (child.connected) child.send('shutdown'); else child.kill();
  });
}

function openWindow(): void {
  if (win) { win.show(); win.focus(); return; }
  const w = new BrowserWindow({
    width: 1360, height: 860, minWidth: 720, minHeight: 480, backgroundColor: '#0f1420', title: 'Agent Factory',
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win = w;
  w.on('closed', () => { win = null; });
  const origin = new URL(appUrl).origin;
  // Links in chat or rendered files open in the browser; the app window only ever shows the app.
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (e, url) => {
    if (new URL(url).origin === origin) return;
    e.preventDefault();
    if (isExternalUrl(url)) void shell.openExternal(url);
  });
  void w.loadURL(appUrl);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => openWindow());
  app.on('activate', () => { if (appUrl) openWindow(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', (e) => {
    if (quitting || !daemon) return;
    e.preventDefault();
    quitting = true;
    void stopDaemon().finally(() => app.quit());
  });

  ipcMain.handle('pick-folder', async (e) => {
    if (e.senderFrame?.url.startsWith(new URL(appUrl).origin) !== true) return null;
    const parent = BrowserWindow.fromWebContents(e.sender);
    const opts = { properties: ['openDirectory' as const] };
    const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    return r.canceled ? null : r.filePaths[0] ?? null;
  });

  void app.whenReady().then(async () => {
    try {
      const userData = app.getPath('userData');
      mkdirSync(userData, { recursive: true });
      const [path, port] = await Promise.all([loginShellPath(), stablePort(join(userData, 'port'))]);
      appUrl = await startDaemon(path, port, join(userData, 'data'));
      openWindow();
    } catch (err) {
      dialog.showErrorBox('Không khởi động được Agent Factory', `${(err as Error).message}\n\nXem log tại:\n${logFile(app.getPath('userData'))}`);
      quitting = true;
      await stopDaemon();
      app.exit(1);
    }
  });
}
