import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Name of the daemon's own permission-bridge server; a project may not redefine it. */
export const FACTORY_MCP = 'factory';

/**
 * MCP servers declared in `<cwd>/.mcp.json`, read fresh on every session start. Only this file is honoured —
 * the runner keeps `--strict-mcp-config`, so user / claude.ai servers stay out. `${VAR}` references are passed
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
