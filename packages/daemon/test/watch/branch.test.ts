import { describe, it, expect, beforeEach } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppEvent } from '@af/shared';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';
import { EventBus } from '../../src/events/bus.ts';
import { BranchTracker, readBranch } from '../../src/watch/branch.ts';
import { tmpDir } from '../helpers.ts';

const SHA = '0123456789abcdef0123456789abcdef01234567';
function gitRepo(head: string): string {
  const root = tmpDir('af-git-');
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, '.git', 'HEAD'), head);
  return root;
}

describe('readBranch', () => {
  it('reads the checked-out branch', () => {
    expect(readBranch(gitRepo('ref: refs/heads/feat/x\n'))).toBe('feat/x');
  });
  it('shows a short sha for a detached HEAD', () => {
    expect(readBranch(gitRepo(`${SHA}\n`))).toBe('0123456');
  });
  it('follows the gitdir pointer of a linked worktree', () => {
    const main = gitRepo('ref: refs/heads/main\n');
    const gitdir = join(main, '.git', 'worktrees', 'wt');
    mkdirSync(gitdir, { recursive: true });
    writeFileSync(join(gitdir, 'HEAD'), 'ref: refs/heads/feat/wt\n');
    const wt = tmpDir('af-wt-');
    writeFileSync(join(wt, '.git'), `gitdir: ${gitdir}\n`);
    expect(readBranch(wt)).toBe('feat/wt');
  });
  it('resolves a relative gitdir against the worktree', () => {
    const wt = tmpDir('af-wt-');
    mkdirSync(join(wt, 'meta'));
    writeFileSync(join(wt, 'meta', 'HEAD'), 'ref: refs/heads/rel\n');
    writeFileSync(join(wt, '.git'), 'gitdir: meta\n');
    expect(readBranch(wt)).toBe('rel');
  });
  it('returns null outside a git repo', () => {
    expect(readBranch(tmpDir('af-nogit-'))).toBeNull();
  });
});

describe('BranchTracker', () => {
  let repo: Repo, bus: EventBus, published: AppEvent[];
  const updates = () => published.filter((e) => e.t === 'project.updated') as Extract<AppEvent, { t: 'project.updated' }>[];

  beforeEach(() => {
    repo = new Repo(openDb(':memory:'));
    bus = new EventBus(repo);
    published = [];
    bus.subscribe((e) => published.push(e));
  });

  it('attaches the branch to projects and publishes only on change', () => {
    const root = gitRepo('ref: refs/heads/main\n');
    const p = repo.upsertProject(root);
    const t = new BranchTracker({ repo, bus });

    t.tick();
    expect(repo.getProject(p.id)!.branch).toBe('main');
    expect(repo.listProjects()[0].branch).toBe('main');
    expect(updates().map((e) => e.project.branch)).toEqual(['main']);

    t.tick();
    expect(updates()).toHaveLength(1);

    writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/feat/y\n');
    t.tick();
    expect(updates().map((e) => e.project.branch)).toEqual(['main', 'feat/y']);
  });

  it('reports null for a non-git project and skips hidden ones', () => {
    const plain = repo.upsertProject(tmpDir('af-nogit-'));
    const hidden = repo.registerProject({ root: gitRepo('ref: refs/heads/main\n'), aidlc: 'none', visible: false });
    new BranchTracker({ repo, bus }).tick();
    expect(repo.getProject(plain.id)!.branch).toBeNull();
    expect(repo.getProject(hidden.id)!.branch).toBeUndefined();
  });
});
