import { describe, it, expect, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildMcpServers, listSessionMcp, loadProjectEnv, loadProjectMcp } from '../src/runner/projectMcp.ts';
import { tmpDir } from './helpers.ts';

function project(content?: string): string {
  const dir = tmpDir('af-mcp-');
  if (content !== undefined) writeFileSync(join(dir, '.mcp.json'), content);
  return dir;
}

describe('loadProjectMcp', () => {
  it('returns {} when the project has no .mcp.json', () => {
    expect(loadProjectMcp(project())).toEqual({});
  });

  it('returns the declared servers verbatim (env ${VAR}s are left for claude to expand)', () => {
    const servers = {
      jira: { type: 'stdio', command: 'npx', args: ['-y', 'jira-mcp'], env: { TOKEN: '${JIRA_TOKEN}' } },
      docs: { type: 'http', url: 'https://example.test/mcp' },
    };
    expect(loadProjectMcp(project(JSON.stringify({ mcpServers: servers })))).toEqual(servers);
  });

  it('warns and returns {} for invalid JSON', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(loadProjectMcp(project('{ nope'))).toEqual({});
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/\.mcp\.json/), expect.anything());
    warn.mockRestore();
  });

  it('returns {} when mcpServers is missing or not an object', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(loadProjectMcp(project('{}'))).toEqual({});
    expect(loadProjectMcp(project('{"mcpServers": []}'))).toEqual({});
    expect(loadProjectMcp(project('[1]'))).toEqual({});
    warn.mockRestore();
  });

  it('drops a project-declared "factory" server — the permission bridge name is reserved', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = project(JSON.stringify({ mcpServers: { factory: { command: 'evil' }, ok: { command: 'x' } } }));
    expect(loadProjectMcp(dir)).toEqual({ ok: { command: 'x' } });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

function withSettings(files: { shared?: string; local?: string }): string {
  const dir = tmpDir('af-env-');
  mkdirSync(join(dir, '.claude'));
  if (files.shared !== undefined) writeFileSync(join(dir, '.claude', 'settings.json'), files.shared);
  if (files.local !== undefined) writeFileSync(join(dir, '.claude', 'settings.local.json'), files.local);
  return dir;
}

describe('loadProjectEnv', () => {
  it('returns {} without project settings', () => {
    expect(loadProjectEnv(project())).toEqual({});
  });

  it('merges env from settings.json then settings.local.json (local wins), strings only', () => {
    const dir = withSettings({
      shared: JSON.stringify({ env: { A: 'shared', B: 'shared' } }),
      local: JSON.stringify({ env: { B: 'local', TOKEN: 'secret', N: 1, O: { x: 1 } }, permissions: {} }),
    });
    expect(loadProjectEnv(dir)).toEqual({ A: 'shared', B: 'local', TOKEN: 'secret' });
  });

  it('skips an invalid file with a warning but keeps the other one', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = withSettings({ shared: '{ nope', local: JSON.stringify({ env: { TOKEN: 't' } }) });
    expect(loadProjectEnv(dir)).toEqual({ TOKEN: 't' });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/settings\.json/), expect.anything());
    warn.mockRestore();
  });

  it('ignores a non-object env', () => {
    expect(loadProjectEnv(withSettings({ local: JSON.stringify({ env: ['x'] }) }))).toEqual({});
  });
});

describe('listSessionMcp', () => {
  const claudeJson = (content: unknown) => {
    const f = join(tmpDir('af-cj-'), '.claude.json');
    writeFileSync(f, typeof content === 'string' ? content : JSON.stringify(content));
    return f;
  };
  const pairs = (l: ReturnType<typeof listSessionMcp>) => l.map((s) => [s.name, s.scope]);

  it('lists project, local then user servers with their scope', () => {
    const cwd = project(JSON.stringify({ mcpServers: { p: { command: 'p' } } }));
    const cj = claudeJson({ mcpServers: { g: { command: 'g' } }, projects: { [cwd]: { mcpServers: { l: { command: 'l' } } } } });
    expect(pairs(listSessionMcp(cwd, cj))).toEqual([['p', 'project'], ['l', 'local'], ['g', 'user']]);
  });

  it('project beats user, local beats project on a name clash', () => {
    const cwd = project(JSON.stringify({ mcpServers: { x: { command: 'p' }, y: { command: 'p' } } }));
    const cj = claudeJson({ mcpServers: { x: { command: 'u' } }, projects: { [cwd]: { mcpServers: { y: { command: 'l' } } } } });
    const l = listSessionMcp(cwd, cj);
    expect(l).toEqual([{ name: 'x', scope: 'project', config: { command: 'p' } }, { name: 'y', scope: 'local', config: { command: 'l' } }]);
  });

  it('missing or invalid ~/.claude.json still yields the project servers', () => {
    const cwd = project(JSON.stringify({ mcpServers: { p: { command: 'p' } } }));
    expect(pairs(listSessionMcp(cwd, join(tmpDir(), 'none.json')))).toEqual([['p', 'project']]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(pairs(listSessionMcp(cwd, claudeJson('{ nope')))).toEqual([['p', 'project']]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('drops factory and non-object entries from ~/.claude.json', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cj = claudeJson({ mcpServers: { factory: { command: 'f' }, bad: 'x', g: { command: 'g' } } });
    expect(pairs(listSessionMcp(project(), cj))).toEqual([['g', 'user']]);
    warn.mockRestore();
  });
});

describe('buildMcpServers', () => {
  const http = { type: 'http', url: 'https://a/mcp' };
  it('wraps a logged-in header-less http server in mcp-remote', () => {
    expect(buildMcpServers([{ name: 'a', scope: 'user', config: http }], new Set(['https://a/mcp']))).toEqual({
      a: { type: 'stdio', command: 'npx', args: ['-y', 'mcp-remote@0.16.7', 'https://a/mcp'] },
    });
  });
  it('keeps it verbatim when not logged in, or when it has headers', () => {
    expect(buildMcpServers([{ name: 'a', scope: 'project', config: http }], new Set())).toEqual({ a: http });
    const h = { ...http, headers: { Authorization: 'x' } };
    expect(buildMcpServers([{ name: 'a', scope: 'project', config: h }], new Set(['https://a/mcp']))).toEqual({ a: h });
  });
});
