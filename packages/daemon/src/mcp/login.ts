import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { t, type McpLoginState } from '@af/shared';
import type { EventBus } from '../events/bus.ts';
import type { McpRemoteServer } from '../runner/mcpRemote.ts';

interface Deps {
  bus: EventBus;
  /** Called once after a login child exits 0 (tokens are in ~/.mcp-auth): reconnect the sessions using the url. */
  onOk: (url: string) => void;
  spawn?: typeof nodeSpawn;
  /** Above mcp-remote's own `--auth-timeout 300`. */
  timeoutMs?: number;
}

/** Browser logins for `mcp-remote` servers (`mcp-remote-client`), one at a time per URL. Settled states stay in memory until the next start. */
export class McpLoginService {
  private states = new Map<string, { state: McpLoginState; error?: string }>();
  private children = new Map<string, ChildProcess>();
  constructor(private d: Deps) {}

  start(server: McpRemoteServer): McpLoginState {
    const { url } = server;
    if (this.children.has(url)) return 'running';
    const child = (this.d.spawn ?? nodeSpawn)(server.login.command, server.login.args, { env: server.login.env, stdio: 'ignore' });
    this.children.set(url, child);
    this.set(url, 'running');
    let settled = false;
    const settle = (state: McpLoginState, error?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (this.children.get(url) === child) this.children.delete(url);
      this.set(url, state, error);
      if (state === 'ok') this.d.onOk(url);
    };
    const timer = setTimeout(() => { child.kill(); settle('failed', t('mcp.loginTimeout')); }, this.d.timeoutMs ?? 360_000);
    child.on('error', (err) => settle('failed', err.message));
    child.on('exit', (code) => (code === 0 ? settle('ok') : settle('failed', t('mcp.loginFailed', { code: String(code) }))));
    return 'running';
  }

  state(url: string): { state: McpLoginState; error?: string } | null { return this.states.get(url) ?? null; }

  shutdown(): void { for (const c of this.children.values()) c.kill('SIGTERM'); }

  private set(url: string, state: McpLoginState, error?: string): void {
    this.states.set(url, error === undefined ? { state } : { state, error });
    this.d.bus.publish({ t: 'mcp.login', url, state, ...(error === undefined ? {} : { error }) });
  }
}
