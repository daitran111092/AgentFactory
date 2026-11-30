import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Config {
  dataDir: string;
  port: number;
  claude: { command: string; args: string[] };
  /** Codex CLI, or null when none was found (Codex accounts are then not offered). */
  codex: { command: string; args: string[] } | null;
  /** OpenCode CLI, or null when none was found (OpenCode sessions are then not offered). */
  opencode: { command: string; args: string[] } | null;
  projectsDir: string;
  imageMode: 'inline' | 'file';
  uiDir: string | null;
  devOrigins: string[];
  publicOrigins: string[];
  claudeHome: string;
  loginMode: 'spawn' | 'terminal';
  gh: { command: string; args: string[] };
  ciPollMs: number | null;
}

const here = dirname(fileURLToPath(import.meta.url));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.FACTORY_PORT ?? 4870);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`Invalid FACTORY_PORT: ${env.FACTORY_PORT}`);
  const bin = env.FACTORY_CLAUDE_BIN ?? 'claude';
  const claude = /\.(mjs|js)$/.test(bin) ? { command: process.execPath, args: [bin] } : { command: bin, args: [] };
  const ghBin = env.FACTORY_GH_BIN ?? 'gh';
  const gh = /\.(mjs|js)$/.test(ghBin) ? { command: process.execPath, args: [ghBin] } : { command: ghBin, args: [] };
  const pollMs = Number(env.FACTORY_CI_POLL_MS);
  const defaultUi = resolve(here, '..', '..', 'ui', 'dist');
  const uiDir = env.FACTORY_UI_DIR ?? (existsSync(defaultUi) ? defaultUi : null);
  const dataDir = resolve(env.FACTORY_DATA_DIR ?? join(homedir(), '.agent-factory'));
  return {
    dataDir,
    port,
    claude,
    codex: findCodex(env),
    opencode: findOpencode(env),
    projectsDir: env.FACTORY_CLAUDE_PROJECTS ?? join(homedir(), '.claude', 'projects'),
    imageMode: env.FACTORY_IMAGE_MODE === 'file' ? 'file' : 'inline',
    uiDir,
    devOrigins: (env.FACTORY_DEV_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    publicOrigins: readPublicOrigins(dataDir),
    claudeHome: env.FACTORY_CLAUDE_HOME ?? join(homedir(), '.claude'),
    loginMode: env.FACTORY_LOGIN_MODE === 'terminal' ? 'terminal' : 'spawn',
    gh,
    ciPollMs: Number.isInteger(pollMs) && pollMs > 0 ? pollMs : null,
  };
}

/** Where the ChatGPT app bundles its Codex CLI; the path has moved between app versions, hence the list. */
export const CODEX_APP_BINS = [
  '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
  '/Applications/ChatGPT.app/Contents/Resources/codex',
];

/** FACTORY_CODEX_BIN (`off` disables Codex, e.g. for e2e), else `codex` on PATH, else the copy inside ChatGPT.app
 *  (not on PATH by default). */
export function findCodex(env: NodeJS.ProcessEnv, exists: (p: string) => boolean = existsSync): { command: string; args: string[] } | null {
  const bin = env.FACTORY_CODEX_BIN;
  if (bin === 'off') return null;
  if (bin) return /\.(mjs|js)$/.test(bin) ? { command: process.execPath, args: [bin] } : { command: bin, args: [] };
  for (const dir of (env.PATH ?? '').split(':').filter(Boolean)) if (exists(join(dir, 'codex'))) return { command: join(dir, 'codex'), args: [] };
  const app = CODEX_APP_BINS.find(exists);
  return app ? { command: app, args: [] } : null;
}

/** Where the standalone OpenCode installer puts its binary (not always on a GUI app's PATH). */
export const OPENCODE_BINS = [
  join(homedir(), '.opencode', 'bin', 'opencode'),
  join(homedir(), '.local', 'bin', 'opencode'),
  '/opt/homebrew/bin/opencode',
  '/usr/local/bin/opencode',
];

/** FACTORY_OPENCODE_BIN (`off` disables OpenCode, e.g. for e2e), else `opencode` on PATH, else a known install path. */
export function findOpencode(env: NodeJS.ProcessEnv, exists: (p: string) => boolean = existsSync): { command: string; args: string[] } | null {
  const bin = env.FACTORY_OPENCODE_BIN;
  if (bin === 'off') return null;
  if (bin) return /\.(mjs|js)$/.test(bin) ? { command: process.execPath, args: [bin] } : { command: bin, args: [] };
  for (const dir of (env.PATH ?? '').split(':').filter(Boolean)) if (exists(join(dir, 'opencode'))) return { command: join(dir, 'opencode'), args: [] };
  const known = OPENCODE_BINS.find(exists);
  return known ? { command: known, args: [] } : null;
}

/**
 * Extra origins this daemon is legitimately served under, read from
 * `<dataDir>/public-origins` (one origin per line; blank lines and `#` comments
 * ignored). Lives in dataDir — not an env var — so it survives `pnpm
 * release:local`/`start:stable`, which spawn the stable daemon with a stripped
 * env (see scripts/stable-lib.mjs) but keep FACTORY_DATA_DIR. Used for a stable
 * tunnel hostname (e.g. `https://remote.example.com`) so the guard accepts it.
 * Malformed entries are dropped: a typo here must not throw at startup
 * (makeGuard calls `new URL(o)`), which would otherwise brick the daemon.
 */
function readPublicOrigins(dataDir: string): string[] {
  let raw: string;
  try {
    raw = readFileSync(join(dataDir, 'public-origins'), 'utf8');
  } catch {
    return [];
  }
  return raw
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('#'))
    .filter((s) => { try { new URL(s); return true; } catch { return false; } });
}

export function resolveBridge(): { command: string; args: string[] } {
  let tsxLoader: string;
  try {
    tsxLoader = (import.meta as any).resolve('tsx');
  } catch {
    // Fallback when import.meta.resolve is not available (test environments)
    const tsxDir = resolve(here, '../../../node_modules/.pnpm');
    if (existsSync(tsxDir)) {
      const pkgs = readdirSync(tsxDir);
      const tsxPkgMatch = pkgs.find((d) => d.startsWith('tsx@'));
      if (tsxPkgMatch) {
        const tsxPath = join(tsxDir, tsxPkgMatch, 'node_modules', 'tsx', 'dist', 'esm', 'index.mjs');
        tsxLoader = `file://${tsxPath}`;
      } else {
        throw new Error('Could not find tsx package in pnpm layout');
      }
    } else {
      throw new Error('Could not resolve tsx loader: pnpm layout not found');
    }
  }
  return { command: process.execPath, args: ['--import', tsxLoader, join(here, 'mcp', 'permission-bridge.ts')] };
}
