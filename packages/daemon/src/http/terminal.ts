import { chmodSync, existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { WebSocket } from 'ws';
import type { IPty } from 'node-pty';
import * as pty from 'node-pty';

/** node-pty ships a `spawn-helper` binary in prebuilds/<platform>-<arch>/; pnpm strips the executable
 *  bit when it unpacks the tarball, which makes `posix_spawnp` fail at runtime. Chmod it 755 on module
 *  load so the daemon survives a fresh `pnpm install` and the `pnpm release:local` reclone. One-shot. */
let helperFixed = false;
function fixSpawnHelper(): void {
  if (helperFixed || process.platform === 'win32') { helperFixed = true; return; }
  helperFixed = true;
  try {
    const req = createRequire(import.meta.url);
    const ptyIndex = req.resolve('node-pty');
    const prebuilds = join(ptyIndex, '..', '..', 'prebuilds', `${process.platform}-${process.arch}`);
    const helper = join(prebuilds, 'spawn-helper');
    if (existsSync(helper)) chmodSync(helper, 0o755);
  } catch { /* best-effort; a system install (apt install node-pty-helper) still works */ }
}
fixSpawnHelper();

const DEFAULT_SHELL = process.env.SHELL || (process.platform === 'win32' ? 'powershell.exe' : '/bin/zsh');

const toInt = (v: unknown, fallback: number, min: number, max: number): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : fallback;
  return Math.max(min, Math.min(max, n));
};

/** Interactive shell session over WebSocket, backed by node-pty.
 *  Protocol:
 *    client → `{init: {cwd?, cols, rows}}` (required first frame, exactly once)
 *            `{data: string}` (stdin — keystrokes)
 *            `{resize: {cols, rows}}` (terminal resize)
 *            `{close: true}` (asks the server to kill the PTY)
 *    server → `{data: string}` (PTY output; ANSI preserved — xterm renders colors/cursor)
 *            `{exit: {code, signal}}` (PTY exited; socket closes right after)
 *            `{error: string}` (bad frame or spawn failure)
 *
 *  Auth is handled by the existing `onRequest` hook on `/api/terminal/ws` — same bearer-or-query-token
 *  guard as /ws. Threat model unchanged from the pre-xterm version: whoever has the token already has
 *  the daemon's shell. */
export function openTerminalSocket(socket: WebSocket): void {
  let child: IPty | null = null;

  const send = (frame: Record<string, unknown>) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(frame));
  };

  socket.on('message', (raw) => {
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(String(raw)); } catch { send({ error: 'invalid JSON' }); return; }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) { send({ error: 'frame must be an object' }); return; }

    if (msg.init && typeof msg.init === 'object' && !Array.isArray(msg.init)) {
      if (child) { send({ error: 'already initialized' }); return; }
      const init = msg.init as { cwd?: unknown; cols?: unknown; rows?: unknown };
      const requested = typeof init.cwd === 'string' ? init.cwd : '';
      const cwd = requested && existsSync(requested) && statSync(requested).isDirectory() ? requested : homedir();
      const cols = toInt(init.cols, 80, 2, 1000);
      const rows = toInt(init.rows, 24, 2, 1000);
      try {
        child = pty.spawn(DEFAULT_SHELL, ['-l'], {
          cwd,
          cols,
          rows,
          env: process.env as Record<string, string>,
          name: 'xterm-256color',
        });
      } catch (err) {
        send({ error: err instanceof Error ? err.message : 'spawn failed' });
        socket.close();
        return;
      }
      child.onData((d) => send({ data: d }));
      child.onExit(({ exitCode, signal }) => {
        send({ exit: { code: exitCode ?? null, signal: signal ?? null } });
        socket.close();
      });
      return;
    }

    if (!child) { send({ error: 'send init first' }); return; }

    if (typeof msg.data === 'string') {
      try { child.write(msg.data); } catch { /* child gone — close event will fire */ }
      return;
    }

    if (msg.resize && typeof msg.resize === 'object' && !Array.isArray(msg.resize)) {
      const r = msg.resize as { cols?: unknown; rows?: unknown };
      try { child.resize(toInt(r.cols, 80, 2, 1000), toInt(r.rows, 24, 2, 1000)); } catch { /* ignore */ }
      return;
    }

    if (msg.close === true) {
      try { child.kill(); } catch { /* already dead */ }
      return;
    }
  });

  // Browser closed the tab, daemon shutting down, or a network blip — don't leave the shell orphaned.
  socket.on('close', () => {
    if (child) {
      try { child.kill(); } catch { /* ignore */ }
      child = null;
    }
  });
}
