import { describe, it, expect, beforeEach } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { AppEvent, RateLimitInfo } from '@af/shared';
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
  login(d: string | null) { this.logins.push(d); return { cancel: () => { this.cancelled++; } }; }
  async logout(d: string | null) { this.state.set(this.key(d), { loggedIn: false, email: null, plan: null }); }
  signIn(d: string | null, email: string) { this.state.set(this.key(d), { loggedIn: true, email, plan: 'pro' }); }
}

let svc: AccountService, auth: FakeAuth, events: AppEvent[], clock: number, root: string;
const T0 = Date.parse('2026-09-29T03:00:00Z');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const allowed = (five: number, week: number): RateLimitInfo => ({ status: 'allowed', window: 'five_hour', resetsAt: null,
  fiveHour: { used: five, resetsAt: '2026-09-29T08:00:00.000Z' }, week: { used: week, resetsAt: '2026-10-03T03:00:00.000Z' } });

beforeEach(async () => {
  const db = openDb(':memory:');
  const bus = new EventBus(new Repo(db));
  events = []; bus.subscribe((e) => events.push(e));
  auth = new FakeAuth(); clock = T0; root = tmpDir('af-accounts-');
  auth.signIn(null, 'main@x.com');
  svc = new AccountService({ repo: new AccountsRepo(db), bus, auth, accountsRoot: root, claudeHome: tmpDir('af-home-'),
    now: () => clock, loginPollMs: 10, loginTimeoutMs: 200 });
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
  it('boots with the default account active, auto-switch on, and its auth status refreshed', () => {
    expect(svc.settings()).toEqual({ activeAccountId: 'default', autoSwitch: true });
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
    expect(() => svc.login(a.id)).toThrow(/đang đăng nhập/i);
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
    expect(svc.get(a.id)).toMatchObject({ loggedIn: false, loginPending: false, loginError: 'Đăng nhập chưa hoàn tất' });
    expect(events.some((e) => e.t === 'account.updated' && e.account.id === a.id && e.account.loginError === 'Đăng nhập chưa hoàn tất')).toBe(true);
  });

  it('loginError is cleared when a new login starts and stays null once it succeeds', async () => {
    const a = svc.create();
    expect(svc.get(a.id)!.loginError).toBeNull();
    svc.login(a.id);
    await wait(260);
    expect(svc.get(a.id)!.loginError).toBe('Đăng nhập chưa hoàn tất');
    svc.login(a.id);
    expect(svc.get(a.id)).toMatchObject({ loginPending: true, loginError: null });
    auth.signIn(svc.configDirOf(a.id), 'a@x.com');
    await wait(40);
    expect(svc.get(a.id)).toMatchObject({ loggedIn: true, loginPending: false, loginError: null });
  });

  it('setSettings refuses an account that is not logged in, and publishes settings.updated', async () => {
    const a = svc.create();
    expect(() => svc.setSettings({ activeAccountId: a.id })).toThrow(/chưa đăng nhập/i);
    const b = await addLoggedIn('b@x.com');
    expect(svc.setSettings({ activeAccountId: b.id, autoSwitch: false })).toEqual({ activeAccountId: b.id, autoSwitch: false });
    expect(events.at(-1)).toMatchObject({ t: 'settings.updated', settings: { activeAccountId: b.id } });
  });

  it('logout of the active account falls back to the first logged-in account', async () => {
    const b = await addLoggedIn('b@x.com');
    svc.setSettings({ activeAccountId: b.id });
    await svc.logout(b.id);
    expect(svc.settings().activeAccountId).toBe('default');
    expect(svc.get(b.id)!.loggedIn).toBe(false);
  });

  it('remove() refuses default, the active account and in-use accounts; otherwise deletes the dir', async () => {
    const b = await addLoggedIn('b@x.com');
    expect(() => svc.remove('default', () => false)).toThrow();
    svc.setSettings({ activeAccountId: b.id });
    expect(() => svc.remove(b.id, () => false)).toThrow(/đang dùng/);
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
