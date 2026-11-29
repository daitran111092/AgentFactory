import { describe, it, expect } from 'vitest';
import { mkdirSync, writeFileSync, realpathSync, symlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { listAllFiles } from '../src/fs/files.ts';
import { tmpDir } from './helpers.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, stdio: 'ignore' });
const put = (root: string, rel: string, body = 'x') => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), body); };
const sorted = async (root: string, opts?: { limit?: number }) => (await listAllFiles(root, opts)).files.sort();

/** Repo with ignored + tracked + untracked files. */
function makeRepo(root: string): void {
  mkdirSync(root, { recursive: true });
  git(root, 'init', '-q');
  put(root, '.gitignore', 'node_modules/\ndist/\n.claude/settings.local.json');
  put(root, 'src/a.ts');
  put(root, 'README.md');
  put(root, 'node_modules/x/i.js');
  put(root, 'dist/b.js');
  put(root, '.claude/settings.local.json');
  put(root, '.claude/settings.json');
  git(root, 'add', '.gitignore', 'src/a.ts');
  git(root, 'commit', '-q', '-m', 'init');
}

describe('listAllFiles', () => {
  it('lists tracked + untracked + git-ignored files, but not ignored directories', async () => {
    const root = realpathSync(tmpDir('af-files-'));
    makeRepo(root);
    expect(await sorted(root)).toEqual(['.claude/settings.json', '.claude/settings.local.json', '.gitignore', 'README.md', 'src/a.ts']);
  });

  it('never lists node_modules in a repo, even when .gitignore does not cover it', async () => {
    const root = realpathSync(tmpDir('af-files-'));
    makeRepo(root);
    put(root, '.gitignore', 'dist/\n');
    put(root, 'pkg/node_modules/z/i.js');
    const files = await sorted(root);
    expect(files.some((f) => f === 'node_modules' || f.startsWith('node_modules/') || f.includes('/node_modules/'))).toBe(false);
    expect(files).toContain('src/a.ts');
  });

  it('skips files deleted from disk but still in the index', async () => {
    const root = realpathSync(tmpDir('af-files-'));
    makeRepo(root);
    execFileSync('rm', [join(root, 'src/a.ts')]);
    expect(await sorted(root)).not.toContain('src/a.ts');
  });

  it('walks a non-git root, skipping node_modules and .git, treating child repos as repos', async () => {
    const root = realpathSync(tmpDir('af-files-'));
    makeRepo(join(root, 'app'));
    put(root, 'notes/todo.md');
    put(root, 'node_modules/y.js');
    const files = await sorted(root);
    expect(files).toContain('app/src/a.ts');
    expect(files).toContain('notes/todo.md');
    expect(files.some((f) => f.startsWith('app/node_modules/') || f.startsWith('app/dist/'))).toBe(false);
    expect(files).not.toContain('node_modules/y.js');
    expect(files.some((f) => f.includes('.git/'))).toBe(false);
  });

  it('expands an untracked nested repo into its files', async () => {
    const root = realpathSync(tmpDir('af-files-'));
    makeRepo(root);
    mkdirSync(join(root, 'inner'));
    git(join(root, 'inner'), 'init', '-q');
    put(root, 'inner/x.ts');
    const files = await sorted(root);
    expect(files).toContain('inner/x.ts');
    expect(files).not.toContain('inner/');
    expect(files.some((f) => f.includes('inner/.git/'))).toBe(false);
  });

  it('is relative to a sub-directory of a repo', async () => {
    const root = realpathSync(tmpDir('af-files-'));
    makeRepo(root);
    put(root, 'src/b.ts');
    put(root, 'src/c.log');
    put(root, '.gitignore', 'node_modules/\ndist/\n.claude/settings.local.json\n*.log\n');
    expect(await sorted(join(root, 'src'))).toEqual(['a.ts', 'b.ts', 'c.log']);
  });

  it('stops at the limit and flags truncation', async () => {
    const root = realpathSync(tmpDir('af-files-'));
    makeRepo(root);
    const r = await listAllFiles(root, { limit: 2 });
    expect(r.files).toHaveLength(2);
    expect(r.truncated).toBe(true);
    expect((await listAllFiles(root, { limit: 5 })).truncated).toBe(false);
  });
  it('a root inside a git-ignored directory falls back to a plain walk', async () => {
    const root = realpathSync(tmpDir('af-files-'));
    makeRepo(root);
    put(root, 'dist/sub/c.js');
    expect(await sorted(join(root, 'dist'))).toEqual(['b.js', 'sub/c.js']);
  });

  it('does not list a tracked symlink to a directory', async () => {
    const root = realpathSync(tmpDir('af-files-'));
    makeRepo(root);
    symlinkSync('src', join(root, 'link-dir'));
    symlinkSync('README.md', join(root, 'link-file'));
    git(root, 'add', 'link-dir', 'link-file');
    git(root, 'commit', '-q', '-m', 'links');
    const files = await sorted(root);
    expect(files).not.toContain('link-dir');
    expect(files).toContain('link-file');
  });

  it('skips .DS_Store in a repo and in a plain walk', async () => {
    const root = realpathSync(tmpDir('af-files-'));
    makeRepo(join(root, 'app'));
    put(root, 'app/.DS_Store');
    put(root, 'app/src/.DS_Store');
    put(root, '.DS_Store');
    put(root, 'notes/.DS_Store');
    put(root, 'notes/todo.md');
    const files = await sorted(root);
    expect(files.some((f) => f.endsWith('.DS_Store'))).toBe(false);
    expect(files).toContain('notes/todo.md');
    expect(files).toContain('app/src/a.ts');
  });
});
