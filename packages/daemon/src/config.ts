import { homedir } from 'node:os';
import { join, delimiter, dirname, resolve } from 'node:path';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Config {
  dataDir: string;
  port: number;
  claude: { command: string; args: string[] };
  projectsDir: string;
  imageMode: 'inline' | 'file';
  uiDir: string | null;
  devOrigins: string[];
  claudeHome: string;
  loginMode: 'spawn' | 'terminal';
}

const here = dirname(fileURLToPath(import.meta.url));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.FACTORY_PORT ?? 4870);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`Invalid FACTORY_PORT: ${env.FACTORY_PORT}`);
  const bin = env.FACTORY_CLAUDE_BIN ?? (process.platform === 'win32' ? findClaudeOnWindows(env) : null) ?? 'claude';
  // In the packaged app execPath is the Electron binary, which only claude's own node can stand in for.
  const claude = /\.(mjs|js)$/.test(bin) ? { command: process.versions.electron ? 'node' : process.execPath, args: [bin] } : { command: bin, args: [] };
  const defaultUi = resolve(here, '..', '..', 'ui', 'dist');
  const uiDir = env.FACTORY_UI_DIR ?? (existsSync(defaultUi) ? defaultUi : null);
  const dataDir = resolve(env.FACTORY_DATA_DIR ?? join(homedir(), '.agent-factory'));
  return {
    dataDir,
    port,
    claude,
    projectsDir: env.FACTORY_CLAUDE_PROJECTS ?? join(homedir(), '.claude', 'projects'),
    imageMode: env.FACTORY_IMAGE_MODE === 'file' ? 'file' : 'inline',
    uiDir,
    devOrigins: (env.FACTORY_DEV_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    claudeHome: env.FACTORY_CLAUDE_HOME ?? join(homedir(), '.claude'),
    loginMode: env.FACTORY_LOGIN_MODE === 'terminal' ? 'terminal' : 'spawn',
  };
}

/**
 * `spawn` without a shell runs only real executables, so a bare `claude` never reaches npm's `claude.cmd` shim on
 * Windows: prefer `claude.exe` (the native installer), else the `cli.js` the shim points at, run through node.
 */
export function findClaudeOnWindows(env: NodeJS.ProcessEnv, exists: (p: string) => boolean = existsSync, read: (p: string) => string = (p) => readFileSync(p, 'utf8')): string | null {
  const home = env.USERPROFILE ?? homedir();
  const dirs = [...(env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean), join(home, '.local', 'bin')];
  for (const d of dirs) if (exists(join(d, 'claude.exe'))) return join(d, 'claude.exe');
  for (const d of dirs) {
    const shim = join(d, 'claude.cmd');
    if (!exists(shim)) continue;
    const m = /%(?:dp0|~dp0)%?\\?([^"\r\n]*cli\.(?:m?js))/i.exec(read(shim));
    if (m && exists(join(d, m[1]!))) return join(d, m[1]!);
  }
  return null;
}

export interface BridgeCommand { command: string; args: string[]; env?: Record<string, string> }

export function resolveBridge(env: NodeJS.ProcessEnv = process.env): BridgeCommand {
  // Packaged app: the bridge is a bundled file, run by the Electron binary in Node mode.
  if (env.FACTORY_BRIDGE_ENTRY) return { command: process.execPath, args: [env.FACTORY_BRIDGE_ENTRY], env: { ELECTRON_RUN_AS_NODE: '1' } };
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
