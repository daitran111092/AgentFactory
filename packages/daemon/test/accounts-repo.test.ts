import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/store/db.ts';
import { AccountsRepo, DEFAULT_ACCOUNT_ID } from '../src/store/accounts.ts';

let repo: AccountsRepo;
beforeEach(() => { repo = new AccountsRepo(openDb(':memory:'), () => '2026-09-29T00:00:00.000Z'); });

describe('AccountsRepo', () => {
  it('creates the default account once, with no config dir and sort order 0', () => {
    repo.ensureDefault(); repo.ensureDefault();
    expect(repo.list()).toHaveLength(1);
    expect(repo.get(DEFAULT_ACCOUNT_ID)).toMatchObject({ configDir: null, sortOrder: 0, loggedIn: false, fiveHour: null, week: null });
  });

  it('round-trips authExpired (default false)', () => {
    repo.ensureDefault();
    expect(repo.get('default')!.authExpired).toBe(false);
    repo.update('default', { authExpired: true });
    expect(repo.get('default')!.authExpired).toBe(true);
    repo.update('default', { label: 'x' });
    expect(repo.get('default')!.authExpired).toBe(true);
  });

  it('appends new accounts after the last sort order', () => {
    repo.ensureDefault();
    repo.insert({ id: 'a', label: 'A', configDir: '/d/a' });
    repo.insert({ id: 'b', label: 'B', configDir: '/d/b' });
    expect(repo.list().map((r) => [r.id, r.sortOrder])).toEqual([['default', 0], ['a', 1], ['b', 2]]);
  });

  it('stores and clears usage windows as a pair of columns', () => {
    repo.ensureDefault();
    repo.update('default', { fiveHour: { used: 0.07, resetsAt: '2026-09-29T08:00:00.000Z' }, week: null, usageAt: 'x' });
    expect(repo.get('default')).toMatchObject({ fiveHour: { used: 0.07, resetsAt: '2026-09-29T08:00:00.000Z' }, week: null, usageAt: 'x' });
    repo.update('default', { fiveHour: null });
    expect(repo.get('default')!.fiveHour).toBeNull();
  });

  it('stores booleans as 0/1 and throws 404 for an unknown id', () => {
    repo.ensureDefault();
    expect(repo.update('default', { loggedIn: true }).loggedIn).toBe(true);
    expect(() => repo.update('nope', { label: 'x' })).toThrow(/not found/i);
  });

  it('reads and writes settings', () => {
    expect(repo.getSetting('active_account_id')).toBeUndefined();
    repo.setSetting('active_account_id', 'a'); repo.setSetting('active_account_id', 'b');
    expect(repo.getSetting('active_account_id')).toBe('b');
  });

  it('deletes an account', () => {
    repo.ensureDefault(); repo.insert({ id: 'a', label: 'A', configDir: '/d/a' });
    expect(repo.delete('a')).toBe(true);
    expect(repo.delete('a')).toBe(false);
  });
});
