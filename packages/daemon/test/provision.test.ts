import { describe, it, expect } from 'vitest';
import { existsSync, lstatSync, mkdirSync, readlinkSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { provisionAccountDir, provisionCodexDir, removeAccountDir } from '../src/accounts/provision.ts';
import { tmpDir } from './helpers.ts';

function fakeHome() {
  const home = tmpDir('af-claudehome-');
  mkdirSync(join(home, 'projects', '-w-x'), { recursive: true });
  writeFileSync(join(home, 'projects', '-w-x', 's.jsonl'), 'keep me');
  writeFileSync(join(home, 'settings.json'), '{}');
  mkdirSync(join(home, 'skills'));
  return home;
}

describe('provisionAccountDir', () => {
  it('symlinks the shared entries that exist and skips the rest', () => {
    const home = fakeHome(); const root = tmpDir('af-accounts-'); const dir = join(root, 'a1');
    provisionAccountDir(dir, home);
    for (const n of ['projects', 'settings.json', 'skills']) {
      expect(lstatSync(join(dir, n)).isSymbolicLink()).toBe(true);
      expect(readlinkSync(join(dir, n))).toBe(join(home, n));
    }
    expect(existsSync(join(dir, 'plugins'))).toBe(false);
    provisionAccountDir(dir, home); // idempotent
  });

  it('creates ~/.claude/projects when missing so resume history is always shared', () => {
    const home = tmpDir('af-claudehome-'); const dir = join(tmpDir('af-accounts-'), 'a1');
    provisionAccountDir(dir, home);
    expect(existsSync(join(home, 'projects'))).toBe(true);
    expect(lstatSync(join(dir, 'projects')).isSymbolicLink()).toBe(true);
  });
});

describe('provisionCodexDir', () => {
  it('creates ~/.codex/sessions and archived_sessions when missing so cross-account resume shares one store (I4)', () => {
    const home = tmpDir('af-codexhome-'); const dir = join(tmpDir('af-accounts-'), 'c1');
    provisionCodexDir(dir, home);
    for (const n of ['sessions', 'archived_sessions']) {
      expect(existsSync(join(home, n))).toBe(true);
      expect(lstatSync(join(dir, n)).isSymbolicLink()).toBe(true);
      expect(readlinkSync(join(dir, n))).toBe(join(home, n));
    }
    expect(existsSync(join(dir, 'config.toml'))).toBe(false);          // other entries still only when present
    provisionCodexDir(dir, home); // idempotent
  });
});

describe('removeAccountDir', () => {
  it('removes the account dir without touching anything behind its symlinks', () => {
    const home = fakeHome(); const root = tmpDir('af-accounts-'); const dir = join(root, 'a1');
    provisionAccountDir(dir, home);
    writeFileSync(join(dir, '.claude.json'), '{}');
    removeAccountDir(dir, root);
    expect(existsSync(dir)).toBe(false);
    expect(readFileSync(join(home, 'projects', '-w-x', 's.jsonl'), 'utf8')).toBe('keep me');
    expect(existsSync(join(home, 'settings.json'))).toBe(true);
    expect(existsSync(join(home, 'skills'))).toBe(true);
  });

  it('refuses a path outside the accounts root', () => {
    const root = tmpDir('af-accounts-');
    expect(() => removeAccountDir(tmpDir('af-other-'), root)).toThrow(/outside/);
    expect(() => removeAccountDir(root, root)).toThrow(/outside/);
  });

  it('is a no-op for a missing dir', () => {
    const root = tmpDir('af-accounts-');
    expect(() => removeAccountDir(join(root, 'gone'), root)).not.toThrow();
  });

  it('refuses when the account path is itself a symlink to a real claude home (would delete through it)', () => {
    const root = tmpDir('af-accounts-');
    const home = fakeHome();
    symlinkSync(join(home, 'skills'), join(home, 'skills-link'));
    const dir = join(root, 'a1');
    symlinkSync(home, dir);
    expect(() => removeAccountDir(dir, root)).toThrow(/not a directory/);
    // The real target and everything inside it (including its own symlink child) must survive untouched.
    expect(existsSync(join(home, 'settings.json'))).toBe(true);
    expect(existsSync(join(home, 'skills'))).toBe(true);
    expect(lstatSync(join(home, 'skills-link')).isSymbolicLink()).toBe(true);
  });

  it('refuses when the account path is a plain file (no ENOTDIR crash)', () => {
    const root = tmpDir('af-accounts-');
    const dir = join(root, 'a1');
    writeFileSync(dir, 'not a dir');
    expect(() => removeAccountDir(dir, root)).toThrow(/not a directory/);
    expect(existsSync(dir)).toBe(true);
  });
});
