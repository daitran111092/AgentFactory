import { describe, it, expect, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadProjectEnv, loadProjectMcp } from '../src/runner/projectMcp.ts';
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
