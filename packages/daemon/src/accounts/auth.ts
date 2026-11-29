import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { claudeEnv } from './env.ts';

export interface AuthStatus { loggedIn: boolean; email: string | null; plan: string | null }
/** `done`: true when `claude auth login` exits 0, false otherwise (spec §4); absent in terminal mode (no child to watch). */
export interface LoginProcess { cancel(): void; done?: Promise<boolean> }
export interface AuthCli {
  status(configDir: string | null): Promise<AuthStatus>;
  login(configDir: string | null): LoginProcess;
  logout(configDir: string | null): Promise<void>;
}

const LOGGED_OUT: AuthStatus = { loggedIn: false, email: null, plan: null };

export function parseAuthStatus(stdout: string): AuthStatus {
  try {
    const j = JSON.parse(stdout);
    if (!j || typeof j !== 'object') return LOGGED_OUT;
    return { loggedIn: j.loggedIn === true, email: typeof j.email === 'string' ? j.email : null,
      plan: typeof j.subscriptionType === 'string' ? j.subscriptionType : null };
  } catch { return LOGGED_OUT; }
}

/** Child exit → login outcome: exit 0 = true; non-zero, killed or failed to spawn = false. */
export function exitedOk(child: ChildProcess): Promise<boolean> {
  return new Promise((resolve) => {
    child.once('exit', (code) => resolve(code === 0));
    child.once('error', () => resolve(false));
  });
}

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Shell line for the terminal-login fallback (spec §2): sets/unsets CLAUDE_CONFIG_DIR, then runs `claude auth login --claudeai`. */
export function terminalLoginCommand(claude: { command: string; args: string[] }, configDir: string | null): string {
  const argv = [claude.command, ...claude.args, 'auth', 'login', '--claudeai'];
  return `${configDir ? `CLAUDE_CONFIG_DIR=${shq(configDir)} ` : 'unset CLAUDE_CONFIG_DIR; '}${argv.map(shq).join(' ')}`;
}

export class ClaudeAuthCli implements AuthCli {
  constructor(private claude: { command: string; args: string[] }, private mode: 'spawn' | 'terminal' = 'spawn') {}

  private run(args: string[], configDir: string | null, timeout = 10_000): Promise<string> {
    return new Promise((resolve) => {
      execFile(this.claude.command, [...this.claude.args, ...args], { env: claudeEnv(configDir), timeout },
        (_err, stdout) => resolve(typeof stdout === 'string' ? stdout : ''));   // exit≠0 still parses stdout; spawn failure ⇒ ''
    });
  }

  async status(configDir: string | null): Promise<AuthStatus> {
    return parseAuthStatus((await this.run(['auth', 'status'], configDir)).trim());
  }

  login(configDir: string | null): LoginProcess {
    if (this.mode === 'terminal') {
      // Fallback when `auth login` needs a TTY (spec §2): open Terminal.app with the command ready to run.
      const cmd = terminalLoginCommand(this.claude, configDir);
      spawn('osascript', ['-e', `tell application "Terminal" to do script ${JSON.stringify(cmd)}`, '-e', 'tell application "Terminal" to activate'],
        { stdio: 'ignore' }).on('error', () => {});
      return { cancel: () => {} };
    }
    const argv = [this.claude.command, ...this.claude.args, 'auth', 'login', '--claudeai'];
    const child = spawn(argv[0], argv.slice(1), { env: claudeEnv(configDir), stdio: 'ignore' });
    child.on('error', () => {});
    return { cancel: () => { if (child.exitCode === null) child.kill('SIGTERM'); }, done: exitedOk(child) };
  }

  async logout(configDir: string | null): Promise<void> {
    await this.run(['auth', 'logout'], configDir);
  }
}
