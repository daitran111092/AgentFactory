import { describe, it, expect } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expandVars, findMcpRemoteServers } from '../src/runner/mcpRemote.ts';
import { tmpDir } from './helpers.ts';

function project(servers?: Record<string, unknown>, localEnv?: Record<string, string>): string {
  const dir = tmpDir('af-mcpr-');
  if (servers) writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: servers }));
  if (localEnv) {
    mkdirSync(join(dir, '.claude'));
    writeFileSync(join(dir, '.claude', 'settings.local.json'), JSON.stringify({ env: localEnv }));
  }
  return dir;
}

describe('findMcpRemoteServers', () => {
  it('derives the login command from an npx mcp-remote entry', () => {
    const dir = project({ sentry: { command: 'npx', args: ['-y', 'mcp-remote@0.16.7', 'https://mcp.sentry.dev/mcp'] } });
    const [s] = findMcpRemoteServers(dir, { baseEnv: {} });
    expect(s).toMatchObject({
      name: 'sentry',
      url: 'https://mcp.sentry.dev/mcp',
      login: { command: 'npx', args: ['-y', '-p', 'mcp-remote@0.16.7', 'mcp-remote-client', 'https://mcp.sentry.dev/mcp', '--auth-timeout', '300'] },
    });
  });

  it('keeps extra args in order and expands ${VAR} from project settings env', () => {
    const dir = project(
      { x: { command: 'npx', args: ['-y', 'mcp-remote', 'https://h.test/mcp', '--header', 'Authorization:Bearer ${T}'] } },
      { T: 'abc' },
    );
    const [s] = findMcpRemoteServers(dir, { baseEnv: {} });
    expect(s.login.args).toEqual(['-y', '-p', 'mcp-remote', 'mcp-remote-client', 'https://h.test/mcp', '--header', 'Authorization:Bearer abc', '--auth-timeout', '300']);
    expect(s.login.env.T).toBe('abc');
  });

  it('merges env as baseEnv < project settings < entry.env', () => {
    const dir = project({ x: { command: 'npx', args: ['mcp-remote', '${U}'], env: { B: 'entry' } } }, { A: 'proj', B: 'proj' });
    const [s] = findMcpRemoteServers(dir, { baseEnv: { A: 'base', U: 'https://u.test/mcp', Z: 'z' } });
    expect(s.url).toBe('https://u.test/mcp');
    expect(s.login.env).toMatchObject({ A: 'proj', B: 'entry', Z: 'z' });
  });

  it('expands args from base+project env only; entry env is not used for args but reaches login.env', () => {
    const dir = project({ x: { command: 'npx', args: ['mcp-remote', 'https://h.test/mcp', '--header', 'A:${ENTRYONLY}', '--header', 'B:${NOPE}'], env: { ENTRYONLY: 'e', REF: '${P}' } } }, { P: 'proj' });
    const [s] = findMcpRemoteServers(dir, { baseEnv: { INHERITED: '${KEEP}' } });
    expect(s.login.args).toContain('A:${ENTRYONLY}');
    expect(s.login.args).toContain('B:${NOPE}');
    expect(s.login.env).toMatchObject({ ENTRYONLY: 'e', REF: 'proj', INHERITED: '${KEEP}' });
  });

  it('supports a bare mcp-remote command', () => {
    const dir = project({ x: { command: 'mcp-remote', args: ['https://h.test/mcp'] } });
    const [s] = findMcpRemoteServers(dir, { baseEnv: {} });
    expect(s.login).toMatchObject({ command: 'mcp-remote-client', args: ['https://h.test/mcp', '--auth-timeout', '300'] });
  });

  it('skips http entries with headers, bunx, missing URL; no .mcp.json → []', () => {
    const dir = project({
      h: { type: 'http', url: 'https://h.test/mcp', headers: { Authorization: 'x' } },
      b: { command: 'bunx', args: ['mcp-remote', 'https://h.test/mcp'] },
      n: { command: 'npx', args: ['-y', 'mcp-remote'] },
    });
    expect(findMcpRemoteServers(dir, { baseEnv: {} })).toEqual([]);
    expect(findMcpRemoteServers(project(), { baseEnv: {} })).toEqual([]);
  });
});

describe('expandVars', () => {
  it('expands ${VAR} and ${VAR:-def}; unknown → empty', () => {
    expect(expandVars('${A:-x}-${B}', { B: 'b' })).toBe('x-b');
    expect(expandVars('${NOPE}', {})).toBe('${NOPE}'); // unset, no default → literal, as claude does
    expect(expandVars('${constructor}', {})).toBe('${constructor}'); // own properties only
    expect(expandVars('${E:-def}', { E: '' })).toBe(''); // set-but-empty is not "unset"
  });

  it('finds user-scope servers from ~/.claude.json with their scope', () => {
    const claudeJson = join(tmpDir(), '.claude.json');
    writeFileSync(claudeJson, JSON.stringify({ mcpServers: { u: { command: 'npx', args: ['-y', 'mcp-remote@0.16.7', 'https://u.test/mcp'] } } }));
    const [s] = findMcpRemoteServers(project(), { claudeJson, baseEnv: {} });
    expect(s).toMatchObject({ name: 'u', scope: 'user', url: 'https://u.test/mcp' });
  });

  it('a header-less http entry logs in through mcp-remote-client', () => {
    const [s] = findMcpRemoteServers(project({ c: { type: 'http', url: 'https://c/mcp' } }), { baseEnv: {} });
    expect(s).toMatchObject({ name: 'c', scope: 'project', url: 'https://c/mcp',
      login: { command: 'npx', args: ['-y', '-p', 'mcp-remote@0.16.7', 'mcp-remote-client', 'https://c/mcp', '--auth-timeout', '300'] } });
  });
});
