import { describe, it, expect, beforeEach } from 'vitest';
import { existsSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppEvent } from '@af/shared';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { AccountsRepo, CODEX_DEFAULT_ID } from '../src/store/accounts.ts';
import { EventBus } from '../src/events/bus.ts';
import { AccountService } from '../src/accounts/service.ts';
import { CODEX_SHARED_ENTRIES } from '../src/accounts/provision.ts';
import { UsagePoller } from '../src/accounts/probe.ts';
import { CodexAuthCli, codexEnv, parseCodexAccount, parseCodexRateLimits, readCodex } from '../src/accounts/codex.ts';
import type { AuthCli, AuthStatus } from '../src/accounts/auth.ts';
import { findCodex } from '../src/config.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { FakeRunner } from './fake-runner.ts';
import { tmpDir } from './helpers.ts';

// Shapes captured from codex-cli 0.171 `app-server` (account/read, account/rateLimits/read).
const LIMITS = { ordinaryUsageAllowed: true, rateLimits: { limitId: 'codex', primary: { usedPercent: 13, windowDurationMins: 300, resetsAt: 1795882416 },
  secondary: { usedPercent: 4, windowDurationMins: 10080, resetsAt: 1796114029 }, planType: 'plus', rateLimitReachedType: null } };
const ACCOUNT = { account: { type: 'chatgpt', email: 'cx@x.com', planType: 'plus', workspaceName: null }, requiresOpenaiAuth: true };

describe('Codex parsers', () => {
  it('maps the 5 h / weekly windows to fiveHour / week (percent → 0..1, epoch → ISO)', () => {
    expect(parseCodexRateLimits(LIMITS)).toEqual({ status: 'allowed', window: null, resetsAt: null,
      fiveHour: { used: 0.13, resetsAt: new Date(1795882416_000).toISOString() },
      week: { used: 0.04, resetsAt: new Date(1796114029_000).toISOString() } });
  });
  it('a reached limit is rejected until the full window resets (week beats 5 h)', () => {
    const full = { ...LIMITS, ordinaryUsageAllowed: false, rateLimits: { ...LIMITS.rateLimits, rateLimitReachedType: 'primary',
      primary: { ...LIMITS.rateLimits.primary, usedPercent: 100 } } };
    expect(parseCodexRateLimits(full)).toMatchObject({ status: 'rejected', window: 'five_hour', resetsAt: new Date(1795882416_000).toISOString() });
    full.rateLimits.secondary = { ...LIMITS.rateLimits.secondary, usedPercent: 100 };
    expect(parseCodexRateLimits(full)).toMatchObject({ window: 'seven_day', resetsAt: new Date(1796114029_000).toISOString() });
  });
  it('garbage or a logged-out home yields null / logged out', () => {
    expect(parseCodexRateLimits(null)).toBeNull();
    expect(parseCodexRateLimits({ rateLimits: 'x' })).toBeNull();
    expect(parseCodexAccount({ account: { account: null }, rateLimits: null })).toEqual({ loggedIn: false, email: null, plan: null });
    expect(parseCodexAccount({ account: ACCOUNT, rateLimits: null })).toEqual({ loggedIn: true, email: 'cx@x.com', plan: 'plus' });
  });
  it('codexEnv sets CODEX_HOME for an account dir and never inherits one for the default', () => {
    expect(codexEnv('/a', { CODEX_HOME: '/x', P: '1' })).toEqual({ CODEX_HOME: '/a', P: '1' });
    expect(codexEnv(null, { CODEX_HOME: '/x', P: '1' })).toEqual({ P: '1' });
  });
});

/** A stand-in `codex` (node script): answers the app-server handshake from $CODEX_HOME/state.json, records argv. */
function fakeCodex(): string {
  const f = join(tmpDir('af-fake-codex-'), 'codex.mjs');
  writeFileSync(f, `
import { readFileSync, appendFileSync, existsSync } from 'node:fs';
import readline from 'node:readline';
const home = process.env.CODEX_HOME ?? 'DEFAULT';
if (process.env.FAKE_CODEX_ARGV) appendFileSync(process.env.FAKE_CODEX_ARGV, JSON.stringify({ home, argv: process.argv.slice(2) }) + '\\n');
if (process.argv[2] !== 'app-server') process.exit(0);
const st = existsSync(home + '/state.json') ? JSON.parse(readFileSync(home + '/state.json', 'utf8')) : null;
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.id === 1) out({ id: 1, result: { codexHome: home } });
  if (m.id === 2) out({ id: 2, result: st ? st.account : { account: null } });
  if (m.id === 3) out(st ? { id: 3, result: st.limits } : { id: 3, error: { code: -32600, message: 'auth required' } });
});
`);
  return f;
}

describe('readCodex / CodexAuthCli (fake app-server)', () => {
  it('reads account + limits of a logged-in CODEX_HOME, and nulls for a logged-out one', async () => {
    const codex = { command: process.execPath, args: [fakeCodex()] };
    const home = tmpDir('af-cx-');
    writeFileSync(join(home, 'state.json'), JSON.stringify({ account: ACCOUNT, limits: LIMITS }));
    expect(await readCodex(codex, home)).toEqual({ account: ACCOUNT, rateLimits: LIMITS });
    expect(await new CodexAuthCli(codex).status(home)).toEqual({ loggedIn: true, email: 'cx@x.com', plan: 'plus' });
    const empty = join(tmpDir('af-cx-'), 'not-yet');
    expect(await new CodexAuthCli(codex).status(empty)).toEqual({ loggedIn: false, email: null, plan: null });
    expect(existsSync(empty)).toBe(true);                                // codex refuses a missing CODEX_HOME
  });
  it('a codex that cannot start resolves to nulls instead of hanging', async () => {
    expect(await readCodex({ command: '/nonexistent/codex', args: [] }, null, 2000)).toEqual({ account: null, rateLimits: null });
  });
  it('login / logout run `codex login` / `codex logout` under the account CODEX_HOME', async () => {
    const argvFile = join(tmpDir(), 'argv.jsonl');
    process.env.FAKE_CODEX_ARGV = argvFile;
    try {
      const cli = new CodexAuthCli({ command: process.execPath, args: [fakeCodex()] });
      const home = tmpDir('af-cx-');
      expect(await cli.login(home).done).toBe(true);
      await cli.logout(home);
    } finally { delete process.env.FAKE_CODEX_ARGV; }
    const { readFileSync } = await import('node:fs');
    const lines = readFileSync(argvFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.map((l) => l.argv[0])).toEqual(['login', 'logout']);
    expect(lines[0].home).not.toBe('DEFAULT');
  });
});

describe('findCodex', () => {
  const has = (...paths: string[]) => (p: string) => paths.includes(p);
  it('FACTORY_CODEX_BIN wins; "off" disables', () => {
    expect(findCodex({ FACTORY_CODEX_BIN: '/x/codex' }, has())).toEqual({ command: '/x/codex', args: [] });
    expect(findCodex({ FACTORY_CODEX_BIN: '/x/fake.mjs' }, has())).toEqual({ command: process.execPath, args: ['/x/fake.mjs'] });
    expect(findCodex({ FACTORY_CODEX_BIN: 'off', PATH: '/bin' }, has('/bin/codex'))).toBeNull();
  });
  it('then PATH, then the copy bundled in ChatGPT.app, else null', () => {
    expect(findCodex({ PATH: '/a:/b' }, has('/b/codex'))).toEqual({ command: '/b/codex', args: [] });
    const app = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
    expect(findCodex({ PATH: '/a' }, has(app))).toEqual({ command: app, args: [] });
    expect(findCodex({ PATH: '/a' }, has())).toBeNull();
  });
});

class FakeAuth implements AuthCli {
  state = new Map<string, AuthStatus>();
  logins: (string | null)[] = [];
  key = (d: string | null) => d ?? '~';
  async status(d: string | null) { return this.state.get(this.key(d)) ?? { loggedIn: false, email: null, plan: null }; }
  login(d: string | null) { this.logins.push(d); return { cancel: () => {} }; }
  async logout(d: string | null) { this.state.set(this.key(d), { loggedIn: false, email: null, plan: null }); }
  signIn(d: string | null, email: string) { this.state.set(this.key(d), { loggedIn: true, email, plan: 'plus' }); }
}

describe('AccountService with Codex accounts', () => {
  let codexHome: string, svc: AccountService, claude: FakeAuth, codex: FakeAuth, events: AppEvent[], db: ReturnType<typeof openDb>;
  const make = (withCodex: boolean) => {
    const bus = new EventBus(new Repo(db));
    events = []; bus.subscribe((e) => events.push(e));
    return new AccountService({ repo: new AccountsRepo(db), bus, auth: claude, codexAuth: withCodex ? codex : undefined,
      accountsRoot: tmpDir('af-accounts-'), claudeHome: tmpDir('af-home-'), codexHome, loginPollMs: 10, loginTimeoutMs: 200 });
  };
  beforeEach(async () => {
    db = openDb(':memory:');
    codexHome = tmpDir('af-codexhome-');
    for (const n of ['sessions', 'skills', 'rules']) mkdirSync(join(codexHome, n));
    writeFileSync(join(codexHome, 'config.toml'), '');
    writeFileSync(join(codexHome, 'auth.json'), '{}');
    claude = new FakeAuth(); codex = new FakeAuth();
    claude.signIn(null, 'main@x.com'); codex.signIn(null, 'cx@x.com');
    svc = make(true);
    await svc.boot();
  });

  it('boot adds the ~/.codex default (labelled with its email) only when a codex CLI exists', async () => {
    expect(svc.list().map((a) => [a.id, a.vendor, a.label, a.loggedIn])).toEqual([
      ['default', 'claude', 'main@x.com', true], [CODEX_DEFAULT_ID, 'codex', 'cx@x.com', true]]);
    expect(svc.get(CODEX_DEFAULT_ID)!.isDefault).toBe(true);
    db = openDb(':memory:');
    const plain = make(false);
    await plain.boot();
    expect(plain.list().map((a) => a.vendor)).toEqual(['claude']);
    expect(() => plain.create('codex')).toThrow('Codex CLI not found');
  });

  it('a new Codex account gets its own CODEX_HOME and logs in through the codex CLI', async () => {
    const a = svc.create('codex');
    expect(a.vendor).toBe('codex');
    const dir = svc.configDirOf(a.id)!;
    expect(existsSync(dir)).toBe(true);
    expect(existsSync(join(dir, 'projects'))).toBe(false);              // no ~/.claude symlinks in a Codex home
    codex.signIn(dir, 'two@x.com');
    svc.login(a.id);
    await new Promise((r) => setTimeout(r, 40));
    expect(codex.logins).toEqual([dir]);
    expect(claude.logins).toEqual([]);
    expect(svc.get(a.id)).toMatchObject({ loggedIn: true, label: 'two@x.com', loginPending: false });
  });

  it('settings expose activeCodexAccountId (codex-default when logged in) and defaultVendor claude', () => {
    expect(svc.settings()).toMatchObject({ activeAccountId: 'default', activeCodexAccountId: CODEX_DEFAULT_ID, defaultVendor: 'claude' });
    expect(svc.setSettings({ defaultVendor: 'codex' }).defaultVendor).toBe('codex');
  });

  it('setSettings keeps each vendor active key to its own vendor', async () => {
    const c2 = svc.create('codex'); codex.signIn(svc.configDirOf(c2.id), 'two@x.com');
    svc.login(c2.id); await new Promise((r) => setTimeout(r, 40));
    expect(svc.setSettings({ activeCodexAccountId: c2.id }).activeCodexAccountId).toBe(c2.id);
    expect(svc.settings().activeAccountId).toBe('default');
    expect(() => svc.setSettings({ activeCodexAccountId: 'default' })).toThrow('Account belongs to a different vendor');
    expect(() => svc.setSettings({ activeAccountId: CODEX_DEFAULT_ID })).toThrow('Account belongs to a different vendor');
  });

  it('active(vendor) / setActive / vendorOf / hasUsable work per vendor', async () => {
    expect(svc.active()).toEqual({ id: 'default', configDir: null });
    expect(svc.active('codex')).toEqual({ id: CODEX_DEFAULT_ID, configDir: null });
    const c2 = svc.create('codex'); const dir = svc.configDirOf(c2.id)!;
    codex.signIn(dir, 'two@x.com'); svc.login(c2.id); await new Promise((r) => setTimeout(r, 40));
    svc.setActive(c2.id);
    expect(svc.active('codex')).toEqual({ id: c2.id, configDir: dir });
    expect(svc.active().id).toBe('default');
    expect(svc.vendorOf(c2.id)).toBe('codex'); expect(svc.vendorOf('nope')).toBeNull();
    expect(svc.hasUsable('codex')).toBe(true); expect(svc.hasUsable('claude')).toBe(true);
    expect(svc.usability(CODEX_DEFAULT_ID)).toBe('ok');
  });

  it('pickTarget stays inside the vendor of the failing account', async () => {
    const c2 = svc.create('codex'); codex.signIn(svc.configDirOf(c2.id), 'two@x.com');
    svc.login(c2.id); await new Promise((r) => setTimeout(r, 40));
    expect(svc.pickTarget(CODEX_DEFAULT_ID)?.id).toBe(c2.id);
    expect(svc.pickTarget('default')).toBeNull();                         // only Claude account is the failing one
    svc.markLimited(c2.id, { status: 'rejected', window: null, resetsAt: '2099-01-01T00:00:00.000Z', fiveHour: null, week: null });
    expect(svc.pickTarget(CODEX_DEFAULT_ID)).toBeNull();                  // Claude is logged in but never a Codex target
  });

  it('earliestReset only considers the asked vendor', () => {
    svc.markLimited(CODEX_DEFAULT_ID, { status: 'rejected', window: null, resetsAt: '2099-01-01T00:00:00.000Z', fiveHour: null, week: null });
    expect(svc.earliestReset()).toBeNull();
    expect(svc.earliestReset('codex')).toBe('2099-01-01T00:00:00.000Z');
  });

  it('a new Codex dir symlinks the shared entries that exist (never auth.json); boot provisions idempotently', async () => {
    const dir = svc.configDirOf(svc.create('codex').id)!;
    for (const n of CODEX_SHARED_ENTRIES) expect(existsSync(join(codexHome, n)) ? lstatSync(join(dir, n)).isSymbolicLink() : !existsSync(join(dir, n))).toBe(true);
    expect(existsSync(join(dir, 'auth.json'))).toBe(false);
    expect(lstatSync(join(dir, 'config.toml')).isSymbolicLink()).toBe(true);
    await svc.boot(); await svc.boot();
    expect(lstatSync(join(dir, 'skills')).isSymbolicLink()).toBe(true);
  });

  it('the Codex default cannot be removed; moving only reorders within the vendor', () => {
    expect(() => svc.remove(CODEX_DEFAULT_ID, () => false)).toThrow("Can't delete the default account");
    const c2 = svc.create('codex');
    const k2 = svc.create('claude');
    svc.patch(k2.id, { move: 'up' });                                    // swaps with 'default', not with the codex rows
    expect(svc.list().filter((a) => a.vendor === 'claude').map((a) => a.id)).toEqual([k2.id, 'default']);
    svc.patch(c2.id, { move: 'up' });
    expect(svc.list().filter((a) => a.vendor === 'codex').map((a) => a.id)).toEqual([c2.id, CODEX_DEFAULT_ID]);
  });

  const loginCodex = async (email: string) => {
    const a = svc.create('codex'); const dir = svc.configDirOf(a.id)!;
    codex.signIn(dir, email); svc.login(a.id); await new Promise((r) => setTimeout(r, 40));
    return { id: a.id, dir };
  };

  it('active(codex) skips a logged-out codex-default for a logged-in Codex account; a Codex session launches on it (C2)', async () => {
    const b = await loginCodex('b@x.com');
    await codex.logout(null);
    await svc.boot();                                                    // codex-default found logged out at boot
    expect(svc.get(CODEX_DEFAULT_ID)!.loggedIn).toBe(false);
    expect(svc.active('codex')).toEqual({ id: b.id, configDir: b.dir });
    expect(svc.settings().activeCodexAccountId).toBe(b.id);
    expect(svc.active('claude').id).toBe('default');
    const repo = new Repo(db); const runner = new FakeRunner();
    const mgr = new SessionManager({ repo, bus: new EventBus(repo), runner, accounts: svc });
    const s = mgr.create({ projectId: repo.upsertProject('/work/web').id, prompt: { text: 'hi' }, vendor: 'codex' });
    expect(s.accountId).toBe(b.id);
    expect(runner.starts[0].opts).toMatchObject({ vendor: 'codex', configDir: b.dir });
  });

  it('active(codex) keeps the stored account when no Codex account is usable', async () => {
    await codex.logout(null);
    await svc.boot();
    expect(svc.active('codex').id).toBe(CODEX_DEFAULT_ID);
  });

  it('a login makes that account active when its vendor active account is unusable (C2)', async () => {
    const a = svc.create('codex'); const dir = svc.configDirOf(a.id)!;
    await codex.logout(null); await svc.boot();                         // nothing Codex usable
    const stored = () => new AccountsRepo(db).getSetting('active_codex_account_id');
    expect(stored()).toBeUndefined();
    codex.signIn(dir, 'b@x.com'); svc.login(a.id); await new Promise((r) => setTimeout(r, 40));
    expect(stored()).toBe(a.id);                                         // persisted, not just the read-time fallback
    expect(svc.settings().activeAccountId).toBe('default');
  });

  it('a login leaves a usable active account alone', async () => {
    const b = await loginCodex('b@x.com');
    expect(svc.get(b.id)!.loggedIn).toBe(true);
    expect(svc.active('codex').id).toBe(CODEX_DEFAULT_ID);
    expect(new AccountsRepo(db).getSetting('active_codex_account_id')).toBeUndefined();
  });

  // R13: only a logged-out active account is skipped; a rate-limited one stays active (auto-switch owns limits).
  const LIMIT = { status: 'rejected', window: null, resetsAt: '2099-01-01T00:00:00.000Z', fiveHour: null, week: null } as const;

  it('a limited active account stays active (Claude and Codex); Switch onto a limited card sticks', async () => {
    const b = await loginCodex('b@x.com');
    svc.markLimited(CODEX_DEFAULT_ID, LIMIT);
    expect(svc.active('codex').id).toBe(CODEX_DEFAULT_ID);
    expect(svc.settings().activeCodexAccountId).toBe(CODEX_DEFAULT_ID);
    const k2 = svc.create('claude'); claude.signIn(svc.configDirOf(k2.id), 'k2@x.com');
    svc.login(k2.id); await new Promise((r) => setTimeout(r, 40));
    svc.markLimited(k2.id, LIMIT);
    expect(svc.setSettings({ activeAccountId: k2.id }).activeAccountId).toBe(k2.id);
    expect(svc.active('claude').id).toBe(k2.id);
    expect(svc.settings().activeCodexAccountId).not.toBe(b.id);
  });

  it('a login does not take over from an active account that is only limited', async () => {
    svc.markLimited(CODEX_DEFAULT_ID, LIMIT);
    await loginCodex('b@x.com');
    expect(new AccountsRepo(db).getSetting('active_codex_account_id')).toBeUndefined();
    expect(svc.active('codex').id).toBe(CODEX_DEFAULT_ID);
  });

  it('logging out the active Codex account falls back inside Codex only, never to Claude', async () => {
    const b = await loginCodex('b@x.com');
    await svc.logout(CODEX_DEFAULT_ID);
    expect(svc.active('codex').id).toBe(b.id);
    expect(svc.active('claude').id).toBe('default');
    await svc.logout(b.id);                                              // no usable Codex left: nothing switches to Claude
    expect(svc.vendorOf(svc.active('codex').id)).toBe('codex');
    expect(svc.settings().activeAccountId).toBe('default');
  });

  it('removing the active Codex account is a 409', async () => {
    const b = await loginCodex('b@x.com');
    svc.setActive(b.id);
    let err: unknown;
    try { svc.remove(b.id, () => false); } catch (e) { err = e; }
    expect(err).toMatchObject({ status: 409, message: expect.stringContaining('Account is in use') });
    expect(svc.get(b.id)).toBeDefined();
  });

  it('the usage poller probes a Codex account with its vendor', async () => {
    const calls: [string | null, string][] = [];
    const poller = new UsagePoller({ accounts: svc, probe: async (dir, vendor) => { calls.push([dir, vendor]); return null; } });
    await poller.refresh(CODEX_DEFAULT_ID);
    await poller.refresh('default');
    expect(calls).toEqual([[null, 'codex'], [null, 'claude']]);
  });
});
