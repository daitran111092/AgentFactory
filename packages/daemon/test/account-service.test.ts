import { describe, it, expect, beforeEach } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { RELOGIN_CONFIRM_HINT, type AppEvent, type RateLimitInfo } from '@af/shared';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { AccountsRepo } from '../src/store/accounts.ts';
import { EventBus } from '../src/events/bus.ts';
import { AccountService } from '../src/accounts/service.ts';
import type { AuthCli, AuthStatus } from '../src/accounts/auth.ts';
import { tmpDir } from './helpers.ts';

class FakeAuth implements AuthCli {
  state = new Map<string, AuthStatus>();
  logins: (string | null)[] = [];
  cancelled = 0;
  key = (d: string | null) => d ?? '~';
  async status(d: string | null) { return this.state.get(this.key(d)) ?? { loggedIn: false, email: null, plan: null }; }
  /** spawn mode: login() exposes `done`, settled by finish(); terminal mode: no `done`. */
  withDone = false;
  finish: (ok: boolean) => void = () => {};
  login(d: string | null) {
    this.logins.push(d);
    const cancel = () => { this.cancelled++; };
    if (!this.withDone) return { cancel };
    return { cancel, done: new Promise<boolean>((r) => { this.finish = r; }) };
  }
  async logout(d: string | null) { this.state.set(this.key(d), { loggedIn: false, email: null, plan: null }); }
  signIn(d: string | null, email: string) { this.state.set(this.key(d), { loggedIn: true, email, plan: 'pro' }); }
}

let svc: AccountService, auth: FakeAuth, events: AppEvent[], clock: number, root: string;
let loggedInCalls: string[], mtime: number | null, mtimeDirs: (string | null)[];
const T0 = Date.parse('2026-09-29T03:00:00Z');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const allowed = (five: number, week: number): RateLimitInfo => ({ status: 'allowed', window: 'five_hour', resetsAt: null,
  fiveHour: { used: five, resetsAt: '2026-09-29T08:00:00.000Z' }, week: { used: week, resetsAt: '2026-10-03T03:00:00.000Z' } });

beforeEach(async () => {
  const db = openDb(':memory:');
  const bus = new EventBus(new Repo(db));
  events = []; bus.subscribe((e) => events.push(e));
  auth = new FakeAuth(); clock = T0; root = tmpDir('af-accounts-');
  loggedInCalls = []; mtime = null; mtimeDirs = [];
  auth.signIn(null, 'main@x.com');
  svc = new AccountService({ repo: new AccountsRepo(db), bus, auth, accountsRoot: root, claudeHome: tmpDir('af-home-'),
    now: () => clock, loginPollMs: 10, loginTimeoutMs: 200,
    onLoggedIn: (id) => { loggedInCalls.push(id); }, credentialsMtime: (d) => { mtimeDirs.push(d); return mtime; } });
  await svc.boot();
});

async function addLoggedIn(email: string) {
  const a = svc.create();
  auth.signIn(svc.configDirOf(a.id), email);
  svc.login(a.id);
  await wait(40);
  return svc.get(a.id)!;
}

describe('AccountService', () => {
  it('setSettings refuses an expired account as active', async () => {
    const b = await addLoggedIn('b@x.com');
    svc.markExpired(b.id);
    expect(() => svc.setSettings({ activeAccountId: b.id })).toThrow('Account login has expired');
  });

  it('markExpired flags once, publishes, makes the account logged-out and skipped by pickTarget', async () => {
    const b = await addLoggedIn('b@x.com');
    events.length = 0;
    expect(svc.markExpired(b.id)).toBe(true);
    expect(svc.markExpired(b.id)).toBe(false);
    expect(svc.get(b.id)!.authExpired).toBe(true);
    expect(events.filter((e) => e.t === 'account.updated')).toHaveLength(1);
    expect(svc.usability(b.id)).toBe('logged-out');
    expect(svc.pickTarget('default')).toBeNull();
    expect(svc.markExpired('nope')).toBe(false);
  });

  it('boots with the default account active, auto-switch on, and its auth status refreshed', () => {
    expect(svc.settings()).toEqual({ activeAccountId: 'default', autoSwitch: true, activeCodexAccountId: null, defaultVendor: 'claude' });
    expect(svc.list()).toEqual([expect.objectContaining({ id: 'default', isDefault: true, loggedIn: true, email: 'main@x.com', label: 'main@x.com' })]);
    expect(svc.active()).toEqual({ id: 'default', configDir: null });
  });

  it('create() provisions a dir under the accounts root', () => {
    const a = svc.create();
    expect(svc.configDirOf(a.id)).toBe(join(root, a.id));
    expect(existsSync(join(root, a.id, 'projects'))).toBe(true);
    expect(a).toMatchObject({ loggedIn: false, isDefault: false, sortOrder: 1 });
  });

  it('login() polls until logged in, stores email/plan/label and clears loginPending', async () => {
    const a = svc.create();
    svc.login(a.id);
    expect(svc.get(a.id)!.loginPending).toBe(true);
    expect(() => svc.login(a.id)).toThrow(/already logging in/i);
    auth.signIn(svc.configDirOf(a.id), 'second@x.com');
    await wait(40);
    expect(svc.get(a.id)).toMatchObject({ loggedIn: true, email: 'second@x.com', plan: 'pro', label: 'second@x.com', loginPending: false });
    expect(auth.cancelled).toBe(1);
    expect(events.some((e) => e.t === 'account.updated' && e.account.id === a.id && e.account.loggedIn)).toBe(true);
  });

  it('login() gives up after the timeout', async () => {
    const a = svc.create();
    svc.login(a.id);
    await wait(260);
    expect(svc.get(a.id)).toMatchObject({ loggedIn: false, loginPending: false, loginError: 'Login not completed' });
    expect(events.some((e) => e.t === 'account.updated' && e.account.id === a.id && e.account.loginError === 'Login not completed')).toBe(true);
  });

  it('loginError is cleared when a new login starts and stays null once it succeeds', async () => {
    const a = svc.create();
    expect(svc.get(a.id)!.loginError).toBeNull();
    svc.login(a.id);
    await wait(260);
    expect(svc.get(a.id)!.loginError).toBe('Login not completed');
    svc.login(a.id);
    expect(svc.get(a.id)).toMatchObject({ loginPending: true, loginError: null });
    auth.signIn(svc.configDirOf(a.id), 'a@x.com');
    await wait(40);
    expect(svc.get(a.id)).toMatchObject({ loggedIn: true, loginPending: false, loginError: null });
  });

  describe('re-login (spec §4)', () => {
    /** A logged-in account whose login then expired. */
    const expiredAccount = async () => {
      const b = await addLoggedIn('b@x.com');
      svc.markExpired(b.id);
      loggedInCalls.length = 0; auth.cancelled = 0;
      return b.id;
    };

    it('spawn mode: an expired account stays loginPending while `auth status` already says loggedIn', async () => {
      const id = await expiredAccount();
      auth.withDone = true;
      svc.login(id);
      await wait(60);                                   // several 10 ms polls
      expect(svc.get(id)).toMatchObject({ loginPending: true, authExpired: true });
      expect(auth.cancelled).toBe(0);
      expect(loggedInCalls).toEqual([]);
    });

    it('spawn mode: login exit 0 → status refreshed, authExpired cleared, loginError null, onLoggedIn once', async () => {
      const id = await expiredAccount();
      auth.withDone = true;
      svc.login(id);
      await wait(30);
      auth.state.set(svc.configDirOf(id)!, { loggedIn: true, email: 'b@x.com', plan: 'max' });
      auth.finish(true);
      await wait(20);
      expect(svc.get(id)).toMatchObject({ loginPending: false, authExpired: false, loginError: null, loggedIn: true, plan: 'max' });
      expect(loggedInCalls).toEqual([id]);
      expect(svc.usability(id)).toBe('ok');
      expect(events.at(-1)).toMatchObject({ t: 'account.updated', account: { id, authExpired: false } });
    });

    it('spawn mode: login exit ≠ 0 → loginError set, expired flag kept, no onLoggedIn', async () => {
      const id = await expiredAccount();
      auth.withDone = true;
      svc.login(id);
      await wait(30);
      auth.finish(false);
      await wait(20);
      expect(svc.get(id)).toMatchObject({ loginPending: false, authExpired: true, loginError: 'Login not completed' });
      expect(loggedInCalls).toEqual([]);
    });

    it('spawn mode: still times out (loginError, process cancelled); a late exit 0 is ignored', async () => {
      const id = await expiredAccount();
      auth.withDone = true;
      svc.login(id);
      await wait(260);
      expect(svc.get(id)).toMatchObject({ loginPending: false, authExpired: true, loginError: 'Login not completed' });
      expect(auth.cancelled).toBe(1);
      auth.finish(true);
      await wait(20);
      expect(svc.get(id)).toMatchObject({ authExpired: true, loginError: 'Login not completed' });
      expect(loggedInCalls).toEqual([]);
    });

    it('spawn mode: a first login (not logged in before) may still end on the status poll; exit 0 also succeeds', async () => {
      const a = svc.create();
      auth.withDone = true;
      svc.login(a.id);
      auth.signIn(svc.configDirOf(a.id), 'c@x.com');
      await wait(40);
      expect(svc.get(a.id)).toMatchObject({ loggedIn: true, loginPending: false, loginError: null, email: 'c@x.com' });
      expect(loggedInCalls).toEqual([a.id]);
      expect(auth.cancelled).toBe(1);
      auth.finish(false);                               // the cancelled child's exit is ignored
      await wait(20);
      expect(svc.get(a.id)!.loginError).toBeNull();

      const d = svc.create();
      svc.login(d.id);
      auth.signIn(svc.configDirOf(d.id), 'd@x.com');
      auth.finish(true);
      await wait(5);
      expect(svc.get(d.id)).toMatchObject({ loggedIn: true, loginPending: false, email: 'd@x.com' });
      expect(loggedInCalls).toEqual([a.id, d.id]);
    });

    it('terminal mode: an expired account waits for the credentials file mtime to change', async () => {
      const id = await expiredAccount();
      mtime = 100;
      svc.login(id);
      await wait(60);
      expect(svc.get(id)).toMatchObject({ loginPending: true, authExpired: true });
      expect(mtimeDirs).toContain(svc.configDirOf(id));
      mtime = 200;
      await wait(30);
      expect(svc.get(id)).toMatchObject({ loginPending: false, authExpired: false, loginError: null });
      expect(loggedInCalls).toEqual([id]);
    });

    it('terminal mode: no credentials signal (mtime null, e.g. Keychain) → login ends quietly, flag kept, no onLoggedIn', async () => {
      const id = await expiredAccount();
      svc.login(id);
      expect(svc.get(id)!.loginPending).toBe(true);
      await wait(40);
      expect(svc.get(id)).toMatchObject({ loginPending: false, authExpired: true, loginError: RELOGIN_CONFIRM_HINT });
      expect(loggedInCalls).toEqual([]);
      expect(events.at(-1)).toMatchObject({ t: 'account.updated', account: { id, loginPending: false, authExpired: true } });
    });

    it('terminal quiet end: expired account becomes usable (to prove the login) with a confirm hint, until a turn decides', async () => {
      const id = await expiredAccount();
      svc.login(id);
      await wait(40);
      expect(svc.get(id)).toMatchObject({ loginPending: false, authExpired: true, loginError: RELOGIN_CONFIRM_HINT });
      expect(svc.usability(id)).toBe('ok');
      expect(svc.setSettings({ activeAccountId: id }).activeAccountId).toBe(id);
      expect(svc.pickTarget('default')).toBeNull();          // auto-switch still never lands on it
      // the next auth failure: back to unusable, hint gone, and a fresh notice is due
      expect(svc.markExpired(id)).toBe(true);
      expect(svc.get(id)).toMatchObject({ authExpired: true, loginError: null });
      expect(svc.usability(id)).toBe('logged-out');
      expect(() => svc.setSettings({ activeAccountId: id })).toThrow('Account login has expired');
      expect(svc.markExpired(id)).toBe(false);
      // another quiet attempt, then a good turn clears flag + hint
      svc.login(id);
      expect(svc.get(id)!.loginError).toBeNull();          // a new login clears the hint
      await wait(40);
      expect(svc.get(id)!.loginError).toBe(RELOGIN_CONFIRM_HINT);
      expect(svc.clearExpired(id)).toBe(true);
      expect(svc.get(id)).toMatchObject({ authExpired: false, loginError: null });
      expect(svc.usability(id)).toBe('ok');
      expect(svc.markExpired(id)).toBe(true);
      expect(svc.usability(id)).toBe('logged-out');        // the attempt was consumed by the good turn
    });

    it('clearExpired clears the flag once and publishes; false when not expired or unknown', async () => {
      const id = await expiredAccount();
      events.length = 0;
      expect(svc.clearExpired(id)).toBe(true);
      expect(svc.get(id)!.authExpired).toBe(false);
      expect(events).toEqual([expect.objectContaining({ t: 'account.updated', account: expect.objectContaining({ id, authExpired: false }) })]);
      expect(svc.clearExpired(id)).toBe(false);
      expect(svc.clearExpired('nope')).toBe(false);
      expect(events).toHaveLength(1);
    });
  });


  it('setSettings refuses an account that is not logged in, and publishes settings.updated', async () => {
    const a = svc.create();
    expect(() => svc.setSettings({ activeAccountId: a.id })).toThrow(/not logged in/i);
    const b = await addLoggedIn('b@x.com');
    expect(svc.setSettings({ activeAccountId: b.id, autoSwitch: false })).toEqual({ activeAccountId: b.id, autoSwitch: false, activeCodexAccountId: null, defaultVendor: 'claude' });
    expect(events.at(-1)).toMatchObject({ t: 'settings.updated', settings: { activeAccountId: b.id } });
  });

  it('logout of the active account falls back to the first logged-in account', async () => {
    const b = await addLoggedIn('b@x.com');
    svc.setSettings({ activeAccountId: b.id });
    await svc.logout(b.id);
    expect(svc.settings().activeAccountId).toBe('default');
    expect(svc.get(b.id)!.loggedIn).toBe(false);
  });

  it('logout of the active account skips an expired account when choosing the next one', async () => {
    const b = await addLoggedIn('b@x.com');
    const c = await addLoggedIn('c@x.com');
    svc.setSettings({ activeAccountId: c.id });
    svc.markExpired('default');
    await svc.logout(c.id);
    expect(svc.settings().activeAccountId).toBe(b.id);
  });

  it('remove() refuses default, the active account and in-use accounts; otherwise deletes the dir', async () => {
    const b = await addLoggedIn('b@x.com');
    expect(() => svc.remove('default', () => false)).toThrow();
    svc.setSettings({ activeAccountId: b.id });
    expect(() => svc.remove(b.id, () => false)).toThrow(/in use/);
    svc.setSettings({ activeAccountId: 'default' });
    expect(() => svc.remove(b.id, () => true)).toThrow(/session/);
    const dir = svc.configDirOf(b.id)!;
    svc.remove(b.id, () => false);
    expect(existsSync(dir)).toBe(false);
    expect(svc.get(b.id)).toBeUndefined();
    expect(events.at(-1)).toMatchObject({ t: 'account.removed', accountId: b.id });
  });

  it('patch(move) swaps sort order with the neighbour', async () => {
    const b = await addLoggedIn('b@x.com');
    const c = await addLoggedIn('c@x.com');
    svc.patch(c.id, { move: 'up' });
    expect(svc.list().map((a) => a.id)).toEqual(['default', c.id, b.id]);
    svc.patch('default', { move: 'up' }); // already first: no-op
    expect(svc.list()[0].id).toBe('default');
  });

  it('recordUsage stores windows, keeps old values for missing ones, and clears an expired/allowed limit', () => {
    svc.recordUsage('default', allowed(0.07, 0.01));
    svc.recordUsage('default', { status: 'allowed', window: null, resetsAt: null, fiveHour: null, week: null });
    expect(svc.get('default')).toMatchObject({ fiveHour: { used: 0.07 }, week: { used: 0.01 }, usageAt: new Date(T0).toISOString() });
    svc.markLimited('default', { ...allowed(1, 0.2), status: 'rejected', resetsAt: '2026-09-29T08:00:00.000Z' });
    expect(svc.get('default')!.limitedUntil).toBe('2026-09-29T08:00:00.000Z');
    svc.recordUsage('default', allowed(0.1, 0.2));
    expect(svc.get('default')!.limitedUntil).toBeNull();
    svc.recordUsage('nope', allowed(0.1, 0.1)); // unknown id: ignored
  });

  it('usability: ok / limited until the reset passes / logged-out / null for unknown', async () => {
    const b = await addLoggedIn('b@x.com');
    expect(svc.usability('default')).toBe('ok');
    expect(svc.usability('nope')).toBeNull();
    svc.markLimited(b.id, { status: 'rejected', window: null, resetsAt: '2026-09-29T08:00:00.000Z', fiveHour: null, week: null });
    expect(svc.usability(b.id)).toBe('limited');
    clock = Date.parse('2026-09-29T08:00:01Z');
    expect(svc.usability(b.id)).toBe('ok');
    await svc.logout(b.id);
    expect(svc.usability(b.id)).toBe('logged-out');
  });

  it('markLimited falls back to the full window reset, then to now+5h', () => {
    expect(svc.markLimited('default', { status: 'rejected', window: null, resetsAt: null,
      fiveHour: { used: 1, resetsAt: '2026-09-29T07:00:00.000Z' }, week: { used: 0.3, resetsAt: '2026-10-01T00:00:00.000Z' } }))
      .toBe('2026-09-29T07:00:00.000Z');
    expect(svc.markLimited('default', { status: 'rejected', window: null, resetsAt: null, fiveHour: null, week: null }))
      .toBe(new Date(T0 + 5 * 3600_000).toISOString());
  });

  it('markLimited takes the later reset when both windows are exhausted, even if info.resetsAt is the earlier one', () => {
    expect(svc.markLimited('default', { status: 'rejected', window: null, resetsAt: '2026-09-29T08:00:00.000Z',
      fiveHour: { used: 1, resetsAt: '2026-09-29T08:00:00.000Z' }, week: { used: 1, resetsAt: '2026-10-03T03:00:00.000Z' } }))
      .toBe('2026-10-03T03:00:00.000Z');
  });

  it('pickTarget: current active if usable, else next usable in order (wrapping), skipping limited/logged-out', async () => {
    const b = await addLoggedIn('b@x.com');
    const c = await addLoggedIn('c@x.com');
    const d = svc.create(); // never logged in
    expect(svc.pickTarget('default')!.id).toBe(b.id);
    svc.markLimited(b.id, { status: 'rejected', window: null, resetsAt: '2026-09-29T09:00:00.000Z', fiveHour: null, week: null });
    expect(svc.pickTarget('default')!.id).toBe(c.id);
    svc.setActive(c.id);
    expect(svc.pickTarget('default')!.id).toBe(c.id);          // someone already switched: follow them
    expect(svc.pickTarget(c.id)!.id).toBe('default');          // wraps past limited b and logged-out d
    svc.markLimited('default', { status: 'rejected', window: null, resetsAt: '2026-09-29T10:00:00.000Z', fiveHour: null, week: null });
    expect(svc.pickTarget(c.id)).toBeNull();
    expect(svc.earliestReset()).toBe('2026-09-29T09:00:00.000Z');
    clock = Date.parse('2026-09-29T09:30:00Z');                 // b's limit expired
    expect(svc.pickTarget(c.id)!.id).toBe(b.id);
    void d;
  });
});

describe('AccountService legacy placeholder labels', () => {
  it.each(['Account mới', 'Mặc định (~/.claude)'])('replaces old label %s with the email once logged in', async (old) => {
    const db = openDb(':memory:');
    const repo = new AccountsRepo(db);
    const a = new FakeAuth();
    a.signIn(null, 'legacy@x.com');
    const bus = new EventBus(new Repo(db));
    const mk = () => new AccountService({ repo, bus, auth: a, accountsRoot: tmpDir('af-accounts-'), claudeHome: tmpDir('af-home-'), now: () => T0 });
    await mk().boot(); // creates the default row
    const id = repo.list()[0]!.id;
    repo.update(id, { label: old });
    await mk().boot();
    expect(repo.get(id)!.label).toBe('legacy@x.com');
  });
});
