import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { allowedBases, assertRoot, resolveInside } from '../src/fs/guard.ts';
import { tmpDir } from './helpers.ts';

const status = (fn: () => unknown): number | undefined => {
  try { fn(); } catch (e) { return (e as { status?: number }).status; }
  return undefined;
};

describe('assertRoot', () => {
  const base = realpathSync(tmpDir());
  mkdirSync(join(base, 'sub'));
  const other = tmpDir();
  const home = join(realpathSync(tmpDir()), 'home');
  mkdirSync(home);

  it('allows base and children, returns realpath', () => {
    expect(assertRoot(base, [base], home)).toBe(base);
    expect(assertRoot(join(base, 'sub'), [base], home)).toBe(join(base, 'sub'));
  });
  it('403 outside every base, 404 when missing', () => {
    expect(status(() => assertRoot(other, [base], home))).toBe(403);
    expect(status(() => assertRoot(join(base, 'nope'), [base], home))).toBe(404);
  });
  it('403 for /, home and ancestors of home even when listed as bases', () => {
    expect(status(() => assertRoot('/', ['/'], home))).toBe(403);
    expect(status(() => assertRoot(home, [home], home))).toBe(403);
    expect(status(() => assertRoot(dirname(home), [dirname(home)], home))).toBe(403);
  });
  it('ignores bases that are /, home or an ancestor of home', () => {
    expect(status(() => assertRoot(join(home, 'x'), [home], home))).toBe(403);
    mkdirSync(join(home, 'x'), { recursive: true });
    expect(status(() => assertRoot(join(home, 'x'), [home], home))).toBe(403);
    expect(status(() => assertRoot(other, ['/'], home))).toBe(403);
    expect(status(() => assertRoot(dirname(home), [dirname(home)], home))).toBe(403);
    mkdirSync(join(home, 'proj'));
    expect(assertRoot(join(home, 'proj'), [join(home, 'proj'), home], home)).toBe(join(home, 'proj'));
  });
  it('403 (not 404) for a missing path outside all bases; 404 when under a base', () => {
    expect(status(() => assertRoot(join(other, 'nope'), [base], home))).toBe(403);
    expect(status(() => assertRoot('/definitely/missing', [base], home))).toBe(403);
    expect(status(() => assertRoot(join(base, 'nope', 'deeper'), [base], home))).toBe(404);
  });
  it('allows linked worktree pointing into a base .git, refuses others', () => {
    const wt = join(realpathSync(tmpDir()), 'wt');
    mkdirSync(wt);
    mkdirSync(join(base, '.git', 'worktrees', 'wt'), { recursive: true });
    writeFileSync(join(wt, '.git'), `gitdir: ${join(base, '.git', 'worktrees', 'wt')}\n`);
    expect(assertRoot(wt, [base], home)).toBe(wt);
    const bad = join(realpathSync(tmpDir()), 'bad');
    mkdirSync(bad);
    writeFileSync(join(bad, '.git'), `gitdir: ${join(other, '.git', 'worktrees', 'x')}\n`);
    expect(status(() => assertRoot(bad, [base], home))).toBe(403);
  });
  it('allows an outside worktree of a repo nested under a non-git base; refuses one whose repo is outside every base', () => {
    const parent = realpathSync(tmpDir());
    mkdirSync(join(parent, 'foo', '.git', 'worktrees', 'w1'), { recursive: true });
    const wt = join(realpathSync(tmpDir()), 'w1');
    mkdirSync(wt);
    writeFileSync(join(wt, '.git'), `gitdir: ${join(parent, 'foo', '.git', 'worktrees', 'w1')}\n`);
    expect(assertRoot(wt, [parent], home)).toBe(wt);

    const elsewhere = realpathSync(tmpDir());
    mkdirSync(join(elsewhere, 'bar', '.git', 'worktrees', 'w2'), { recursive: true });
    const wt2 = join(realpathSync(tmpDir()), 'w2');
    mkdirSync(wt2);
    writeFileSync(join(wt2, '.git'), `gitdir: ${join(elsewhere, 'bar', '.git', 'worktrees', 'w2')}\n`);
    expect(status(() => assertRoot(wt2, [parent], home))).toBe(403);
  });
  it('refuses a gitdir that is not <top>/.git/worktrees/<name>', () => {
    const parent = realpathSync(tmpDir());
    mkdirSync(join(parent, '.git', 'modules', 'x'), { recursive: true });
    const wt = join(realpathSync(tmpDir()), 'odd');
    mkdirSync(wt);
    writeFileSync(join(wt, '.git'), `gitdir: ${join(parent, '.git', 'modules', 'x')}\n`);
    expect(status(() => assertRoot(wt, [parent], home))).toBe(403);
  });
  it('matches the worktree repo by realpath (gitdir written through a symlink)', () => {
    const parent = realpathSync(tmpDir());
    mkdirSync(join(parent, 'foo', '.git', 'worktrees', 'w3'), { recursive: true });
    const alias = join(realpathSync(tmpDir()), 'alias');
    symlinkSync(parent, alias);
    const wt = join(realpathSync(tmpDir()), 'w3');
    mkdirSync(wt);
    writeFileSync(join(wt, '.git'), `gitdir: ${join(alias, 'foo', '.git', 'worktrees', 'w3')}\n`);
    expect(assertRoot(wt, [parent], home)).toBe(wt);
  });
});

describe('allowedBases', () => {
  it('collects visible project roots and session cwds, keeping a missing one in nearest-real-ancestor form', () => {
    const a = realpathSync(tmpDir());
    const b = realpathSync(tmpDir());
    const repo = {
      listVisibleProjects: () => [{ root: a }, { root: '/definitely/missing' }],
      listSessions: () => [{ cwd: b }, { cwd: a }],
    };
    expect(allowedBases(repo as never).sort()).toEqual([a, b, '/definitely/missing'].sort());
  });
});

describe('resolveInside', () => {
  const root = realpathSync(tmpDir());
  const other = tmpDir();
  mkdirSync(join(root, 'sub'));
  writeFileSync(join(root, 'sub', 'f.txt'), 'x');
  symlinkSync(other, join(root, 'out'));
  symlinkSync('./sub', join(root, 'in'));

  it('resolves inside paths and inward symlinks', () => {
    expect(resolveInside(root, 'sub/f.txt')).toBe(join(root, 'sub', 'f.txt'));
    expect(resolveInside(root, 'in')).toBe(join(root, 'sub'));
    expect(resolveInside(root, '')).toBe(root);
  });
  it('403 for .., absolute, and outward symlinks', () => {
    expect(status(() => resolveInside(root, '../x'))).toBe(403);
    expect(status(() => resolveInside(root, '/etc/hosts'))).toBe(403);
    expect(status(() => resolveInside(root, 'out'))).toBe(403);
  });
  it('404 for missing', () => {
    expect(status(() => resolveInside(root, 'missing'))).toBe(404);
  });
});
