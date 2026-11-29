import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { McpScope } from '@af/shared';

/** Name of the daemon's own permission-bridge server; a project may not redefine it. */
export const FACTORY_MCP = 'factory';

/**
 * MCP servers declared in `<cwd>/.mcp.json`, read fresh on every session start. `${VAR}` references are passed
 * through untouched; claude expands them itself. Any problem yields `{}` so a bad file never blocks a session.
 */
export function loadProjectMcp(cwd: string): Record<string, unknown> {
  const file = join(cwd, '.mcp.json');
  let raw: string;
  try { raw = readFileSync(file, 'utf8'); } catch { return {}; } // no file ⇒ no project servers
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch (err) {
    console.warn(`[mcp] ${file} is not valid JSON; ignoring project MCP servers`, err);
    return {};
  }
  const servers = (parsed as { mcpServers?: unknown } | null)?.mcpServers;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
    console.warn(`[mcp] ${file} has no "mcpServers" object; ignoring it`);
    return {};
  }
  const { [FACTORY_MCP]: reserved, ...rest } = servers as Record<string, unknown>;
  if (reserved !== undefined) console.warn(`[mcp] ${file} declares "${FACTORY_MCP}", which is reserved; skipping that entry`);
  return rest;
}

export interface SessionMcpServer { name: string; scope: McpScope; config: Record<string, unknown> }

/** Claude's own config: user-scope (`mcpServers`) and local-scope (`projects[cwd].mcpServers`) servers. Always the real home, never an account's
 *  CLAUDE_CONFIG_DIR; FACTORY_CLAUDE_JSON overrides it (tests). */
export const CLAUDE_JSON = join(homedir(), '.claude.json');
export const MCP_REMOTE_PKG = 'mcp-remote@0.16.7';

const objectEntries = (v: unknown): [string, Record<string, unknown>][] =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.entries(v).filter((e): e is [string, Record<string, unknown>] => !!e[1] && typeof e[1] === 'object' && !Array.isArray(e[1]))
    : [];

/**
 * Every MCP server a Claude session in `cwd` starts: `.mcp.json` plus `~/.claude.json` user and local scope. On a name clash
 * local beats project beats user (Claude's own precedence); `factory` is reserved everywhere. Order: project/local in
 * declaration order, then user. A missing or broken `~/.claude.json` only drops its servers.
 */
export function listSessionMcp(cwd: string, claudeJson: string = process.env.FACTORY_CLAUDE_JSON ?? CLAUDE_JSON): SessionMcpServer[] {
  let cj: { mcpServers?: unknown; projects?: Record<string, { mcpServers?: unknown } | undefined> } = {};
  try { cj = JSON.parse(readFileSync(claudeJson, 'utf8')) ?? {}; } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`[mcp] cannot read ${claudeJson}; ignoring its MCP servers`, err);
  }
  const byName = new Map<string, SessionMcpServer>();
  const scopes: [McpScope, unknown][] = [['project', loadProjectMcp(cwd)], ['local', cj?.projects?.[cwd]?.mcpServers], ['user', cj?.mcpServers]];
  for (const [scope, servers] of scopes) {
    for (const [name, config] of objectEntries(servers)) {
      if (name === FACTORY_MCP) { if (scope !== 'project') console.warn(`[mcp] ${scope} scope declares "${FACTORY_MCP}", which is reserved; skipping that entry`); continue; }
      if (scope === 'user' && byName.has(name)) continue; // project / local win
      byName.set(name, { name, scope, config });
    }
  }
  return [...byName.values()];
}

/** Url of a remote (`http`/`sse`) entry without `headers` — one that may need a browser (OAuth) login; else null. */
export function isOAuthHttp(config: Record<string, unknown>): string | null {
  return (config.type === 'http' || config.type === 'sse') && typeof config.url === 'string' && !('headers' in config) ? config.url : null;
}

/** `--mcp-config` servers: verbatim, except OAuth http entries already logged in via mcp-remote, which run through it (tokens in ~/.mcp-auth). */
export function buildMcpServers(servers: SessionMcpServer[], oauthUrls: ReadonlySet<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const s of servers) {
    const url = isOAuthHttp(s.config);
    out[s.name] = url && oauthUrls.has(url) ? { type: 'stdio', command: 'npx', args: ['-y', MCP_REMOTE_PKG, url] } : s.config;
  }
  return out;
}

/**
 * `env` of the project's `.claude/settings.json` then `.claude/settings.local.json` (local wins), strings only.
 * claude expands `${VAR}` in --mcp-config *before* it applies settings env, so the runner exports these to the
 * child itself — otherwise a token kept in settings.local.json never reaches `.mcp.json`. User settings are not read.
 */
export function loadProjectEnv(cwd: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of ['settings.json', 'settings.local.json']) {
    const file = join(cwd, '.claude', name);
    let raw: string;
    try { raw = readFileSync(file, 'utf8'); } catch { continue; }
    let env: unknown;
    try { env = (JSON.parse(raw) as { env?: unknown } | null)?.env; } catch (err) {
      console.warn(`[mcp] ${file} is not valid JSON; ignoring its env`, err);
      continue;
    }
    if (!env || typeof env !== 'object' || Array.isArray(env)) continue;
    for (const [k, v] of Object.entries(env)) if (typeof v === 'string') out[k] = v;
  }
  return out;
}
