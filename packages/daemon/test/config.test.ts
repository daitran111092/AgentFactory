import { describe, it, expect } from 'vitest';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { findClaudeOnWindows, loadConfig, resolveBridge } from '../src/config.ts';
import { tmpDir } from './helpers.ts';

describe('loadConfig', () => {
  it('uses stable defaults', () => {
    const c = loadConfig({});
    expect(c.port).toBe(4870);
    expect(c.dataDir).toBe(join(homedir(), '.agent-factory'));
    expect(c.claude).toEqual({ command: 'claude', args: [] });
    expect(c.projectsDir).toBe(join(homedir(), '.claude', 'projects'));
    expect(c.imageMode).toBe('inline');
    expect(c.devOrigins).toEqual([]);
  });
  it('runs a .mjs claude binary through node', () => {
    const c = loadConfig({ FACTORY_CLAUDE_BIN: '/x/fake-claude.mjs', FACTORY_PORT: '4899', FACTORY_DEV_ORIGINS: 'http://localhost:5173, http://localhost:5174' });
    expect(c.claude).toEqual({ command: process.execPath, args: ['/x/fake-claude.mjs'] });
    expect(c.port).toBe(4899);
    expect(c.devOrigins).toEqual(['http://localhost:5173', 'http://localhost:5174']);
  });
  it('a packaged bridge runs in Electron node mode, the mode reaching only the bridge', () => {
    expect(resolveBridge({ FACTORY_BRIDGE_ENTRY: '/app/bridge.mjs' })).toEqual({ command: process.execPath, args: ['/app/bridge.mjs'], env: { ELECTRON_RUN_AS_NODE: '1' } });
  });
  it('finds claude on Windows: claude.exe first, else the cli.js of the npm shim', () => {
    const env = { PATH: '/npm', USERPROFILE: '/home' };
    expect(findClaudeOnWindows(env, (p) => p === join('/home', '.local', 'bin', 'claude.exe'))).toBe(join('/home', '.local', 'bin', 'claude.exe'));
    const cli = join('/npm', 'node_modules/@anthropic-ai/claude-code/cli.js');
    const shim = 'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules/@anthropic-ai/claude-code/cli.js" %*';
    expect(findClaudeOnWindows(env, (p) => p === join('/npm', 'claude.cmd') || p === cli, () => shim)).toBe(cli);
    expect(findClaudeOnWindows(env, () => false)).toBeNull();
  });
  it('rejects a bad port', () => {
    expect(() => loadConfig({ FACTORY_PORT: 'abc' })).toThrow(/FACTORY_PORT/);
  });
  it('defaults claudeHome to ~/.claude and loginMode to spawn; both overridable', () => {
    const c = loadConfig({});
    expect(c.claudeHome).toBe(join(homedir(), '.claude'));
    expect(c.loginMode).toBe('spawn');
    const o = loadConfig({ FACTORY_CLAUDE_HOME: '/h', FACTORY_LOGIN_MODE: 'terminal' });
    expect(o).toMatchObject({ claudeHome: '/h', loginMode: 'terminal' });
  });

});

describe('resolveBridge', () => {
  it('runs the TypeScript bridge through tsx with an absolute loader path', () => {
    const b = resolveBridge();
    expect(b.command).toBe(process.execPath);
    expect(b.args[0]).toBe('--import');
    expect(b.args[1]).toMatch(/^file:\/\//);
    expect(existsSync(fileURLToPath(b.args[1]))).toBe(true);
    expect(b.args[2]).toMatch(/mcp[\\/]permission-bridge\.ts$/);
  });
});
