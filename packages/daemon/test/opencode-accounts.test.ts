import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { AccountsRepo, OPENCODE_DEFAULT_ID } from '../src/store/accounts.ts';
import { EventBus } from '../src/events/bus.ts';
import { AccountService } from '../src/accounts/service.ts';
import type { AuthCli, AuthStatus } from '../src/accounts/auth.ts';
import { OpencodeAuthCli } from '../src/accounts/opencode.ts';
import { FAKE_OPENCODE, tmpDir } from './helpers.ts';

class FakeAuth implements AuthCli {
  loggedIn = false;
  async status(): Promise<AuthStatus> { return { loggedIn: this.loggedIn, email: null, plan: null }; }
  login() { return { cancel: () => {} }; }
  async logout() { this.loggedIn = false; }
}

let svc: AccountService, opencode: FakeAuth, claude: FakeAuth;
beforeEach(async () => {
  const db = openDb(':memory:');
  const bus = new EventBus(new Repo(db));
  claude = new FakeAuth(); claude.loggedIn = true;
  opencode = new FakeAuth();
  svc = new AccountService({ repo: new AccountsRepo(db), bus, auth: claude, opencodeAuth: opencode,
    accountsRoot: tmpDir('af-accounts-'), claudeHome: tmpDir('af-home-'), loginPollMs: 10, loginTimeoutMs: 200 });
  await svc.boot();
});

describe('AccountService × OpenCode', () => {
  it('boots one global OpenCode default account (logged out when the CLI has no credentials)', () => {
    expect(svc.list().find((a) => a.id === OPENCODE_DEFAULT_ID)).toMatchObject({ id: OPENCODE_DEFAULT_ID, vendor: 'opencode', isDefault: true, loggedIn: false });
    expect(svc.active('opencode')).toEqual({ id: OPENCODE_DEFAULT_ID, configDir: null });
    expect(svc.hasUsable('opencode')).toBe(false);
  });

  it('becomes usable after OpenCode has credentials; it is always the active OpenCode account', async () => {
    opencode.loggedIn = true;
    await svc.boot();
    expect(svc.get(OPENCODE_DEFAULT_ID)!.loggedIn).toBe(true);
    expect(svc.hasUsable('opencode')).toBe(true);
    expect(svc.active('opencode')).toEqual({ id: OPENCODE_DEFAULT_ID, configDir: null });
    svc.setActive(OPENCODE_DEFAULT_ID); // one account: accepted as a no-op
    expect(svc.active('opencode').id).toBe(OPENCODE_DEFAULT_ID);
  });

  it('does not create extra OpenCode accounts, and cannot log out or delete the default', async () => {
    expect(() => svc.create('opencode')).toThrow('OpenCode accounts are managed by OpenCode itself');
    await expect(svc.logout(OPENCODE_DEFAULT_ID)).rejects.toThrow('Log out from OpenCode itself');
    expect(() => svc.remove(OPENCODE_DEFAULT_ID, () => false)).toThrow("Can't delete the default account");
  });

  it('remembers opencode as the default vendor for new sessions', () => {
    expect(svc.setSettings({ defaultVendor: 'opencode' }).defaultVendor).toBe('opencode');
    expect(svc.settings().defaultVendor).toBe('opencode');
    expect(svc.defaultVendor()).toBe('opencode');
  });

  it('OpencodeAuthCli.status reads `opencode auth export`', async () => {
    process.env.FAKE_OPENCODE_AUTH = JSON.stringify([
      { id: 'c1', integrationID: 'github-copilot', label: 'OAuth', active: true },
      { id: 'c2', integrationID: 'opencode', label: 'Personal', active: true },
    ]);
    const cli = new OpencodeAuthCli({ command: process.execPath, args: [FAKE_OPENCODE] });
    expect(await cli.status()).toEqual({ loggedIn: true, email: null, plan: 'Personal' });
    process.env.FAKE_OPENCODE_AUTH = '[]';
    expect(await cli.status()).toEqual({ loggedIn: false, email: null, plan: null });
    delete process.env.FAKE_OPENCODE_AUTH;
  });
});
