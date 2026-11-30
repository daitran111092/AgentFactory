import { execFile, spawn } from 'node:child_process';
import type { AuthCli, AuthStatus, LoginProcess } from './auth.ts';
import type { Cmd } from './codex.ts';

/** One row of `opencode auth export`; only the non-secret fields are read. */
interface Credential { id?: unknown; integrationID?: unknown; label?: unknown; active?: unknown }

const LOGGED_OUT: AuthStatus = { loggedIn: false, email: null, plan: null };

function parseExport(stdout: string): Credential[] {
  try {
    const j = JSON.parse(stdout);
    return Array.isArray(j) ? (j as Credential[]) : [];
  } catch { return []; }
}

/** Stable identity of the saved credentials (ids change on every new login). */
function signature(creds: Credential[]): string {
  return JSON.stringify(creds.map((c) => [String(c.id ?? ''), String(c.integrationID ?? ''), String(c.label ?? '')]).sort());
}

function authStatus(creds: Credential[]): AuthStatus {
  const active = creds.filter((c) => c.active !== false);
  if (!active.length) return LOGGED_OUT;
  const personal = active.find((c) => c.integrationID === 'opencode');
  return { loggedIn: true, email: null, plan: typeof personal?.label === 'string' ? personal.label : null };
}

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** OpenCode keeps every provider login globally (`opencode auth`), so an app account is just that one store. */
export class OpencodeAuthCli implements AuthCli {
  constructor(private opencode: Cmd) {}

  private export(): Promise<Credential[]> {
    return new Promise((resolve) => {
      execFile(this.opencode.command, [...this.opencode.args, 'auth', 'export'], { timeout: 10_000 },
        (_err, stdout) => resolve(parseExport(typeof stdout === 'string' ? stdout : '')));
    });
  }

  async status(): Promise<AuthStatus> { return authStatus(await this.export()); }

  /** `opencode auth login` is an interactive wizard, so it runs in Terminal.app (like Claude's terminal fallback).
   *  `done` resolves true when the credential store changes after the window opened. */
  login(): LoginProcess {
    let before: string | null = null;
    void this.export().then((c) => { before = signature(c); });
    const cmd = [this.opencode.command, ...this.opencode.args, 'auth', 'login'].map(shq).join(' ');
    spawn('osascript', ['-e', `tell application "Terminal" to do script ${JSON.stringify(cmd)}`, '-e', 'tell application "Terminal" to activate'],
      { stdio: 'ignore' }).on('error', () => {});

    let stopped = false;
    let timer: NodeJS.Timeout | undefined;
    let poll: NodeJS.Timeout | undefined;
    const done = new Promise<boolean>((resolve) => {
      const started = Date.now();
      const finish = (ok: boolean) => {
        if (stopped) return;
        stopped = true;
        if (poll) clearInterval(poll);
        if (timer) clearTimeout(timer);
        resolve(ok);
      };
      poll = setInterval(() => {
        void this.export().then((c) => {
          const now = signature(c);
          if (before !== null && now !== before) finish(true);
        });
      }, 2000);
      timer = setTimeout(() => finish(false), 5 * 60_000);
    });
    return { cancel: () => { stopped = true; if (poll) clearInterval(poll); if (timer) clearTimeout(timer); }, done };
  }

  async logout(): Promise<void> {
    // The wizard would ask for one integration; the app does not guess which. See opencode.logoutUnsupported.
    throw new Error('OpenCode manages its own logins');
  }
}
