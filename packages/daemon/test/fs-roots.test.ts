import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AppEvent } from '@af/shared';
import { lastUnique, repoTop, sessionRoots } from '../src/fs/roots.ts';
import { tmpDir } from './helpers.ts';

const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, stdio: 'pipe' });
const call = (name: string, input: Record<string, unknown>): AppEvent =>
  ({ t: 'tool.called', sessionId: 's', agentRef: 'main', toolUseId: 'u', name, input }) as unknown as AppEvent;
const touched = (...paths: string[]): AppEvent => ({ t: 'files.touched', paths }) as unknown as AppEvent;

let parent: string, app: string, wt: string;
beforeAll(() => {
  parent = realpathSync(tmpDir('af-roots-'));
  app = join(parent, 'app');
  mkdirSync(join(app, 'src'), { recursive: true });
  git(app, 'init');
  git(app, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-m', 'init');
  git(app, 'worktree', 'add', '../app-wt', '-b', 'x');
  wt = join(parent, 'app-wt');
  writeFileSync(join(app, 'src', 'a.ts'), 'a');
  writeFileSync(join(wt, 'b.ts'), 'b');
});

describe('sessionRoots', () => {
  it('last edit in a worktree outside cwd becomes recent, listed right after cwd', async () => {
    const r = await sessionRoots(parent, [call('Write', { file_path: join(app, 'src/a.ts') }), call('Edit', { file_path: join(wt, 'b.ts') })]);
    expect(r.recent).toBe(wt);
    expect(r.recentFile).toBe(join(wt, 'b.ts'));
    expect(r.roots[0].kind).toBe('cwd');
    expect(r.roots[1]).toMatchObject({ path: wt, kind: 'worktree', exists: true });
    expect(r.roots.find((x) => x.path === app)?.kind).toBe('repo');
    const paths = r.roots.map((x) => x.path);
    expect(new Set(paths).size).toBe(paths.length);
  });
  it('a file written from Bash counts as an edit', async () => {
    const r = await sessionRoots(parent, [call('Bash', { command: `cd ${wt} && echo b > b.ts` })]);
    expect(r.recent).toBe(wt);
    expect(r.recentFile).toBe(join(wt, 'b.ts'));
  });
  it('no events gives just cwd', async () => {
    expect(await sessionRoots(parent, [])).toEqual({ roots: [{ path: parent, label: expect.any(String), kind: 'cwd', exists: true }], recent: parent, recentFile: null });
  });
  it('skips deleted written paths', async () => {
    const gone = join(wt, 'gone.ts');
    const r = await sessionRoots(parent, [call('Write', { file_path: join(app, 'src/a.ts') }), call('Write', { file_path: gone })]);
    expect(r.recentFile).toBe(join(app, 'src/a.ts'));
    expect(r.recent).toBe(app);
  });
  it('counts files.touched, resolving relative paths against cwd', async () => {
    const r = await sessionRoots(app, [touched('src/a.ts')]);
    expect(r.recentFile).toBe(join(app, 'src/a.ts'));
    expect(r.roots[0]).toMatchObject({ path: app, kind: 'cwd' });
    expect(r.roots.map((x) => x.path)).toContain(wt);
  });
  it('lists unedited worktrees last and labels relative to cwd', async () => {
    const r = await sessionRoots(parent, [touched(join(app, 'src/a.ts'))]);
    expect(r.roots.map((x) => x.path)).toEqual([parent, app, wt]);
    expect(r.roots[1].label).toBe('app');
    expect(r.roots[2].label).toBe('app-wt');
  });
});

describe('lastUnique', () => {
  it('keeps each path once, at its last occurrence', () => {
    expect(lastUnique(['a', 'b', 'a', 'c', 'b'])).toEqual(['a', 'c', 'b']);
    expect(lastUnique([])).toEqual([]);
  });
});

describe('repoTop', () => {
  it('finds .git dir or file, null otherwise', () => {
    expect(repoTop(join(app, 'src'))).toBe(app);
    expect(repoTop(join(wt, 'b.ts'))).toBe(wt);
    expect(repoTop('/')).toBeNull();
  });
});
