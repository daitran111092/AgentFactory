import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RateLimitInfo } from '@af/shared';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { AccountsRepo } from '../src/store/accounts.ts';
import { EventBus } from '../src/events/bus.ts';
import { AccountService } from '../src/accounts/service.ts';
import { probeUsage, UsagePoller } from '../src/accounts/probe.ts';
import type { AuthCli } from '../src/accounts/auth.ts';
import { FAKE_CLAUDE, tmpDir } from './helpers.ts';

const INFO = { status: 'allowed', rateLimitType: 'five_hour', resetsAt: 1790670000,
  unifiedWindows: { five_hour: { utilization: 0.25, resetsAt: 1790670000 }, seven_day: { utilization: 0.5, resetsAt: 1790827200 } } };

describe('probeUsage (fake-claude one-shot)', () => {
  it('returns the rate limit info of a one-shot run', async () => {
    process.env.FAKE_CLAUDE_RATE_LIMIT = JSON.stringify(INFO);
    const info = await probeUsage({ command: process.execPath, args: [FAKE_CLAUDE] }, null, tmpDir());
    delete process.env.FAKE_CLAUDE_RATE_LIMIT;
    expect(info).toMatchObject({ status: 'allowed', fiveHour: { used: 0.25 }, week: { used: 0.5 } });
  });
  it('never persists a session transcript (--no-session-persistence) so probes stay out of History', async () => {
    const argvFile = join(tmpDir(), 'argv.jsonl');
    process.env.FAKE_CLAUDE_ARGV_FILE = argvFile;
    try { await probeUsage({ command: process.execPath, args: [FAKE_CLAUDE] }, null, tmpDir()); }
    finally { delete process.env.FAKE_CLAUDE_ARGV_FILE; }
    const argv = JSON.parse(readFileSync(argvFile, 'utf8').trim().split('\n')[0]) as string[];
    expect(argv).toContain('--no-session-persistence');
    expect(argv).toEqual(expect.arrayContaining(['-p', 'hi', '--model', 'haiku']));
  });
  it('returns null when the CLI emits no rate limit event or cannot start', async () => {
    expect(await probeUsage({ command: process.execPath, args: [FAKE_CLAUDE] }, null, tmpDir())).toBeNull();
    expect(await probeUsage({ command: '/nonexistent', args: [] }, null, tmpDir())).toBeNull();
  });
  it('returns null when cwd cannot be created (e.g. beneath an existing regular file)', async () => {
    const file = join(tmpDir(), 'not-a-dir');
    writeFileSync(file, 'x');
    expect(await probeUsage({ command: process.execPath, args: [FAKE_CLAUDE] }, null, join(file, 'sub'))).toBeNull();
  });
});

describe('UsagePoller', () => {
  let repo: AccountsRepo, svc: AccountService, clock: number, calls: (string | null)[], result: RateLimitInfo | null, poller: UsagePoller;
  const auth: AuthCli = { status: async () => ({ loggedIn: true, email: 'a@b', plan: 'pro' }), login: () => ({ cancel() {} }), logout: async () => {} };
  beforeEach(async () => {
    const db = openDb(':memory:');
    clock = Date.parse('2026-09-29T03:00:00Z'); calls = []; result = null;
    repo = new AccountsRepo(db);
    svc = new AccountService({ repo, bus: new EventBus(new Repo(db)), auth, accountsRoot: tmpDir(), claudeHome: tmpDir(), now: () => clock });
    await svc.boot();
    poller = new UsagePoller({ accounts: svc, probe: async (d) => { calls.push(d); return result; }, staleMs: 600_000, idleStaleMs: 1_800_000, now: () => clock });
  });
  const addAccount = (loggedIn = true) => { const a = svc.create(); repo.update(a.id, { loggedIn }); return a.id; };
  const OK: RateLimitInfo = { status: 'allowed', window: null, resetsAt: null, fiveHour: { used: 0.2, resetsAt: 'x' }, week: null };

  it('also refreshes inactive logged-in accounts, one per tick, active first', async () => {
    const b = addAccount();
    addAccount(false);                                   // never probed: not logged in
    result = OK;
    await poller.tick();
    expect(calls).toEqual([null]);                       // active (default) first
    clock += 60_000; await poller.tick();
    expect(calls).toEqual([null, svc.configDirOf(b)]);
    expect(svc.get(b)!.fiveHour).toEqual({ used: 0.2, resetsAt: 'x' });
    clock += 60_000; await poller.tick();
    expect(calls).toHaveLength(2);                       // everyone fresh, nothing to do
  });

  it('inactive accounts use the sparser idleStaleMs cadence', async () => {
    const b = addAccount();
    result = OK;
    await poller.tick(); await poller.tick();            // default, then b
    clock += 11 * 60_000; await poller.tick();
    expect(calls.at(-1)).toBeNull();                     // active stale after 10 min
    clock += 10 * 60_000; await poller.tick();
    expect(calls.filter((c) => c === svc.configDirOf(b))).toHaveLength(1);  // b still fresh at 21 min
    clock += 10 * 60_000; await poller.tick(); await poller.tick();   // active is due again too: it goes first
    expect(calls.filter((c) => c === svc.configDirOf(b))).toHaveLength(2);  // b stale after 30 min
  });

  it('skips expired accounts and accounts still limited, until the limit passes', async () => {
    const b = addAccount(); const c = addAccount();
    repo.update(b, { authExpired: true });
    repo.update(c, { limitedUntil: new Date(clock + 3_600_000).toISOString() });
    result = OK;
    await poller.tick(); clock += 60_000; await poller.tick();
    expect(calls).toEqual([null]);
    clock += 3_600_000; await poller.tick(); await poller.tick();     // active first, then c
    expect(calls).toContain(svc.configDirOf(c));
    expect(calls).not.toContain(svc.configDirOf(b));
  });

  it('probes the active account when its usage is stale, then not again while fresh', async () => {
    result = { status: 'allowed', window: null, resetsAt: null, fiveHour: { used: 0.1, resetsAt: 'x' }, week: null };
    await poller.tick();
    expect(calls).toEqual([null]);
    expect(svc.get('default')!.fiveHour).toEqual({ used: 0.1, resetsAt: 'x' });
    clock += 5 * 60_000; await poller.tick();
    expect(calls).toHaveLength(1);
    clock += 6 * 60_000; await poller.tick();
    expect(calls).toHaveLength(2);
  });

  it('backs off after a failed probe instead of retrying every tick', async () => {
    result = null;
    await poller.tick(); clock += 60_000; await poller.tick(); clock += 60_000; await poller.tick();
    expect(calls).toHaveLength(1);
    clock += 10 * 60_000; await poller.tick();
    expect(calls).toHaveLength(2);
  });

  it('a rejected probe marks the account limited', async () => {
    result = { status: 'rejected', window: 'five_hour', resetsAt: '2026-09-29T05:00:00.000Z', fiveHour: { used: 1, resetsAt: '2026-09-29T05:00:00.000Z' }, week: null };
    await poller.refresh('default');
    expect(svc.get('default')!.limitedUntil).toBe('2026-09-29T05:00:00.000Z');
  });

  it('a throwing probe is swallowed (refresh resolves) and busy is reset for the next refresh', async () => {
    let throwCalls = 0;
    const throwing = new UsagePoller({ accounts: svc, probe: async () => { throwCalls++; throw new Error('boom'); }, staleMs: 600_000, now: () => clock });
    await expect(throwing.refresh('default')).resolves.toBeUndefined();
    expect(throwCalls).toBe(1);
    clock += 700_000;
    await expect(throwing.refresh('default')).resolves.toBeUndefined();
    expect(throwCalls).toBe(2);
  });
});
