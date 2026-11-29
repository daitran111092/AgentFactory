import type { McpScope } from '@af/shared';
import { MCP_REMOTE_PKG, isOAuthHttp, listSessionMcp, loadProjectEnv } from './projectMcp.ts';

export interface McpRemoteServer { name: string; scope: McpScope; url: string; login: { command: string; args: string[]; env: Record<string, string> } }

const PKG = /^mcp-remote(@\S+)?$/;
const AUTH_TIMEOUT = ['--auth-timeout', '300'];

/** `${VAR}` / `${VAR:-default}` expansion like claude: unset → default, or the literal `${VAR}` when no default; set-but-empty stays ''. */
export function expandVars(s: string, env: Record<string, string | undefined>): string {
  return s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_m, name: string, def?: string) => {
    const v = Object.hasOwn(env, name) ? env[name] : undefined;
    return v !== undefined ? v : (def ?? _m);
  });
}

/**
 * Session MCP servers (every scope, see listSessionMcp) that can log in through a browser, each with the `mcp-remote-client`
 * command that does it: entries that run `mcp-remote` (OAuth proxies), and header-less http/sse entries (logged in with the
 * pinned mcp-remote, then started through it — buildMcpServers). `${VAR}`s in args/entry env expand against baseEnv < project
 * settings env (as claude does); the child env is baseEnv < project < entry. Entries without a URL are skipped.
 */
export function findMcpRemoteServers(cwd: string, o: { claudeJson?: string; baseEnv?: NodeJS.ProcessEnv } = {}): McpRemoteServer[] {
  const baseEnv = o.baseEnv ?? process.env;
  const out: McpRemoteServer[] = [];
  const projectEnv = loadProjectEnv(cwd);
  const plainEnv = (): Record<string, string> => {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries({ ...baseEnv, ...projectEnv })) if (typeof v === 'string') env[k] = v;
    return env;
  };
  for (const { name, scope, config: e } of listSessionMcp(cwd, o.claudeJson)) {
    const httpUrl = isOAuthHttp(e);
    if (httpUrl) {
      out.push({ name, scope, url: httpUrl, login: { command: 'npx', args: ['-y', '-p', MCP_REMOTE_PKG, 'mcp-remote-client', httpUrl, ...AUTH_TIMEOUT], env: plainEnv() } });
      continue;
    }
    if (typeof e.command !== 'string' || !Array.isArray(e.args ?? [])) continue;
    const entryEnv: Record<string, string> = {};
    if (e.env && typeof e.env === 'object' && !Array.isArray(e.env)) {
      for (const [k, v] of Object.entries(e.env)) if (typeof v === 'string') entryEnv[k] = v;
    }
    // claude expands args from its own env (base + project settings env) only; the entry's `env` is not used for args.
    const argEnv: Record<string, string | undefined> = { ...baseEnv, ...projectEnv };
    const args = ((e.args ?? []) as unknown[]).filter((a): a is string => typeof a === 'string').map((a) => expandVars(a, argEnv));

    let command: string;
    let loginArgs: string[];
    let after: string[];
    if (e.command === 'npx') {
      const i = args.findIndex((a) => PKG.test(a));
      if (i < 0) continue;
      after = args.slice(i + 1);
      command = 'npx';
      loginArgs = [...args.slice(0, i), '-p', args[i], 'mcp-remote-client', ...after, ...AUTH_TIMEOUT];
    } else if (e.command === 'mcp-remote') {
      after = args;
      command = 'mcp-remote-client';
      loginArgs = [...args, ...AUTH_TIMEOUT];
    } else continue;

    const url = after.find((a) => /^https?:\/\//.test(a));
    if (!url) continue;
    const env = plainEnv();
    for (const [k, v] of Object.entries(entryEnv)) env[k] = expandVars(v, argEnv);
    out.push({ name, scope, url, login: { command, args: loginArgs, env } });
  }
  return out;
}
