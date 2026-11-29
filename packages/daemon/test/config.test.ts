import { describe, it, expect } from 'vitest';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadConfig, resolveBridge } from '../src/config.ts';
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
    // publicOrigins is NOT asserted here: loadConfig({}) reads the real
    // ~/.agent-factory/public-origins, so this is machine-dependent. The empty
    // case is covered with tmp-dir isolation by "has empty publicOrigins when the file is absent".
  });
  it('runs a .mjs claude binary through node', () => {
    const c = loadConfig({ FACTORY_CLAUDE_BIN: '/x/fake-claude.mjs', FACTORY_PORT: '4899', FACTORY_DEV_ORIGINS: 'http://localhost:5173, http://localhost:5174' });
    expect(c.claude).toEqual({ command: process.execPath, args: ['/x/fake-claude.mjs'] });
    expect(c.port).toBe(4899);
    expect(c.devOrigins).toEqual(['http://localhost:5173', 'http://localhost:5174']);
  });
  it('rejects a bad port', () => {
    expect(() => loadConfig({ FACTORY_PORT: 'abc' })).toThrow(/FACTORY_PORT/);
  });
  it('reads public origins from <dataDir>/public-origins, ignoring blanks, comments and malformed entries', () => {
    const d = tmpDir();
    writeFileSync(join(d, 'public-origins'), [
      'https://remote.example.com',
      '  https://other.example.com  ', // trimmed
      '', '   ',                        // blank lines dropped
      '# a comment',                    // comment dropped
      'not a url',                      // malformed dropped
    ].join('\n'));
    const c = loadConfig({ FACTORY_DATA_DIR: d });
    expect(c.publicOrigins).toEqual(['https://remote.example.com', 'https://other.example.com']);
  });
  it('has empty publicOrigins when the file is absent', () => {
    expect(loadConfig({ FACTORY_DATA_DIR: tmpDir() }).publicOrigins).toEqual([]);
  });
  it('defaults claudeHome to ~/.claude and loginMode to spawn; both overridable', () => {
    const c = loadConfig({});
    expect(c.claudeHome).toBe(join(homedir(), '.claude'));
    expect(c.loginMode).toBe('spawn');
    const o = loadConfig({ FACTORY_CLAUDE_HOME: '/h', FACTORY_LOGIN_MODE: 'terminal' });
    expect(o).toMatchObject({ claudeHome: '/h', loginMode: 'terminal' });
  });

  it('gh binary and CI poll override', () => {
    expect(loadConfig({}).gh).toEqual({ command: 'gh', args: [] });
    expect(loadConfig({}).ciPollMs).toBeNull();
    const c = loadConfig({ FACTORY_GH_BIN: '/x/fake-gh.mjs', FACTORY_CI_POLL_MS: '300' });
    expect(c.gh).toEqual({ command: process.execPath, args: ['/x/fake-gh.mjs'] });
    expect(c.ciPollMs).toBe(300);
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
