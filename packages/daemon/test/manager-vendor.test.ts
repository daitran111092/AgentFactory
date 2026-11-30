import { describe, it, expect, beforeEach } from 'vitest';
import type { AppEvent, RateLimitInfo, Vendor } from '@af/shared';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { EventBus } from '../src/events/bus.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { VendorRunner } from '../src/runner/vendor.ts';
import type { AccountPort } from '../src/accounts/service.ts';
import { FakeRunner, tick } from './fake-runner.ts';

/** Two Claude accounts (A, B), two Codex accounts (X, Y) and one OpenCode account (O). */
class FakeAccounts implements AccountPort {
  vendors: Record<string, Vendor> = { A: 'claude', B: 'claude', X: 'codex', Y: 'codex', O: 'opencode' };
  dirs: Record<string, string | null> = { A: null, B: '/acc/B', X: '/codex/X', Y: '/codex/Y', O: null };
  activeIds: Record<Vendor, string> = { claude: 'A', codex: 'X', opencode: 'O' };
  def: Vendor = 'claude';
  limited = new Set<string>();
  usable: Record<Vendor, boolean> = { claude: true, codex: true, opencode: true };
  active(v: Vendor = 'claude') { const id = this.activeIds[v]; return { id, configDir: this.dirs[id] ?? null }; }
  autoSwitch() { return true; }
  label(id: string) { return `acc-${id}`; }
  count(v?: Vendor) { return Object.keys(this.vendors).filter((id) => !v || this.vendors[id] === v).length; }
  recordUsage() {}
  markLimited(id: string) { this.limited.add(id); return '2026-11-28T08:00:00.000Z'; }
  pickTarget(from: string) {
    const v = this.vendors[from];
    const next = Object.keys(this.vendors).find((id) => id !== from && this.vendors[id] === v && !this.limited.has(id));
    return next ? { id: next, label: this.label(next) } : null;
  }
  setActive(id: string) { this.activeIds[this.vendors[id]] = id; }
  vendorOf(id: string) { return this.vendors[id] ?? null; }
  hasUsable(v: Vendor) { return this.usable[v]; }
  earliestReset() { return '2026-11-28T08:00:00.000Z'; }
  configDirOf(id: string) { return this.dirs[id] ?? null; }
  markExpired() { return false; }
  clearExpired() { return false; }
  usability(id: string) { return !(id in this.vendors) ? null : this.limited.has(id) ? 'limited' as const : 'ok' as const; }
  defaultVendor() { return this.def; }
  setDefaultVendor(v: Vendor) { this.def = v; }
}

const REJECTED: RateLimitInfo = { status: 'rejected', window: 'five_hour', resetsAt: '2026-11-28T08:00:00.000Z', fiveHour: { used: 1, resetsAt: '2026-11-28T08:00:00.000Z' }, week: null };

let repo: Repo, bus: EventBus, runner: FakeRunner, mgr: SessionManager, acc: FakeAccounts, events: AppEvent[], projectId: string;
beforeEach(() => {
  repo = new Repo(openDb(':memory:')); bus = new EventBus(repo); runner = new FakeRunner(); acc = new FakeAccounts();
  mgr = new SessionManager({ repo, bus, runner, accounts: acc });
  events = []; bus.subscribe((e) => events.push(e));
  projectId = repo.upsertProject('/work/web').id;
});
const settle = async () => { for (let i = 0; i < 10; i++) await tick(); };
const hitLimit = (sid: string, h = runner.last) => {
  h.q.push({ kind: 'rateLimit', info: REJECTED });
  h.emit({ t: 'turn.finished', sessionId: sid, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: null, durationMs: 1, isError: true });
};
const create = (extra: Record<string, unknown> = {}) => mgr.create({ projectId, prompt: { text: 'a' }, ...extra });

describe('SessionManager × vendor', () => {
  it('resolves the vendor: explicit → project default account vendor → defaultVendor, and persists it', () => {
    acc.def = 'codex';
    expect(repo.getSession(create().id)!.vendor).toBe('codex');                    // defaultVendor
    repo.setProjectAccount(projectId, 'B');
    expect(repo.getSession(create().id)!.vendor).toBe('claude');                   // project default account
    repo.setProjectAccount(projectId, 'Y');
    acc.def = 'claude';
    expect(repo.getSession(create().id)!.vendor).toBe('codex');
    expect(repo.getSession(create({ vendor: 'claude' }).id)!.vendor).toBe('claude'); // explicit wins
  });

  it('an implicit Codex (defaultVendor or project default) falls back to Claude when no Codex account is usable (I3)', () => {
    acc.def = 'codex'; acc.usable.codex = false;
    expect(create().vendor).toBe('claude');                                       // remembered defaultVendor
    repo.setProjectAccount(projectId, 'Y');
    expect(create().vendor).toBe('claude');                                       // logged-out Codex project default
    expect(() => create({ vendor: 'codex' })).toThrow('No logged-in Codex account'); // explicit still refused
    expect(acc.def).toBe('codex');
  });

  it('create never writes defaultVendor (only POST /api/sessions remembers an explicit pick)', () => {
    acc.def = 'codex';
    repo.setProjectAccount(projectId, 'B'); // Claude project default → the session runs on Claude
    expect(create().vendor).toBe('claude');
    expect(acc.def).toBe('codex');
    expect(create({ vendor: 'claude' }).vendor).toBe('claude');
    expect(acc.def).toBe('codex');
  });

  it('a create resuming Claude history runs on Claude', () => {
    acc.def = 'codex';
    const s = create({ resumeId: 'claude-hist-1', vendor: 'codex' });
    expect(s.vendor).toBe('claude');
    expect(runner.starts[0].opts).toMatchObject({ vendor: 'claude', resumeId: 'claude-hist-1' });
  });

  it('refuses a Codex session when no Codex account is usable', () => {
    acc.usable.codex = false;
    expect(() => create({ vendor: 'codex' })).toThrow(expect.objectContaining({ status: 400, message: 'No logged-in Codex account' }));
    expect(repo.listSessions()).toHaveLength(0);
  });

  it('ignores permissionMode/effort on a Codex create (stores the defaults)', () => {
    const s = create({ vendor: 'codex', permissionMode: 'plan', effort: 'high' });
    expect(repo.getSession(s.id)).toMatchObject({ permissionMode: 'default', effort: null });
    expect(runner.starts[0].opts).toMatchObject({ permissionMode: 'default', effort: null });
  });

  it('launches a Codex session with vendor codex on the Codex active account', () => {
    acc.activeIds.codex = 'Y';
    const s = create({ vendor: 'codex' });
    expect(runner.starts[0].opts).toMatchObject({ vendor: 'codex', configDir: '/codex/Y' });
    expect(repo.getSession(s.id)!.accountId).toBe('Y');
    create({ vendor: 'claude' });
    expect(runner.starts[1].opts).toMatchObject({ vendor: 'claude', configDir: null });
  });

  it('a pinned Claude account / Claude project default is ignored on a Codex session', () => {
    repo.setProjectAccount(projectId, 'B');
    const s = create({ vendor: 'codex', accountId: 'B', accountPinned: true });
    expect(runner.starts[0].opts).toMatchObject({ vendor: 'codex', configDir: '/codex/X' });
    expect(repo.getSession(s.id)).toMatchObject({ accountId: 'X', accountPinned: false });
  });

  it('a Codex project default account is used for a Codex session', () => {
    repo.setProjectAccount(projectId, 'Y');
    create();
    expect(runner.starts[0].opts).toMatchObject({ vendor: 'codex', configDir: '/codex/Y' });
  });

  it('a Codex limit switches to the other Codex account, never to a Claude one', async () => {
    const s = create({ vendor: 'codex' });
    runner.last.emit({ t: 'session.claudeId', sessionId: s.id, claudeSessionId: 'th-1' });
    hitLimit(s.id);
    await settle();
    expect(acc.activeIds).toEqual({ claude: 'A', codex: 'Y', opencode: 'O' });
    expect(runner.starts[1].opts).toMatchObject({ vendor: 'codex', configDir: '/codex/Y', resumeId: 'th-1' });
    expect(events).toContainEqual(expect.objectContaining({ t: 'account.switched', sessionId: s.id, fromLabel: 'acc-X', toLabel: 'acc-Y' }));
  });

  it('caps auto-resumes at the number of accounts of the session vendor', async () => {
    acc.pickTarget = () => ({ id: 'Y', label: 'acc-Y' }); // a target that keeps failing
    const s = create({ vendor: 'codex' });
    for (let i = 0; i < 4; i++) { hitLimit(s.id); await settle(); }
    expect(runner.starts).toHaveLength(3); // 1 launch + 2 resumes (count('codex') = 2), the 3rd limit errors out
    expect(repo.getSession(s.id)!.state).toBe('error');
  });

  it('setAccount refuses an account of the other vendor', async () => {
    const c = create({ vendor: 'codex' });
    await expect(mgr.setAccount(c.id, 'B')).rejects.toMatchObject({ status: 400, message: 'This session runs on Codex' });
    const k = create({ vendor: 'claude' });
    await expect(mgr.setAccount(k.id, 'Y')).rejects.toMatchObject({ status: 400, message: 'This session runs on Claude' });
  });

  it('clear and updateSettings on a Codex session → 400 Codex does not support this yet', async () => {
    const c = create({ vendor: 'codex' });
    runner.last.emit({ t: 'turn.finished', sessionId: c.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: null, durationMs: 1, isError: false });
    await settle();
    await expect(mgr.clear(c.id)).rejects.toMatchObject({ status: 400, message: 'Codex does not support this yet' });
    await expect(mgr.updateSettings(c.id, { permissionMode: 'plan' })).rejects.toMatchObject({ status: 400, message: 'Codex does not support this yet' });
  });

  it('a Codex resume failure ends the session in error with the runner message', async () => {
    const s = create({ vendor: 'codex' });
    runner.last.exit(1, ['Could not resume the Codex conversation']);
    await settle();
    expect(repo.getSession(s.id)!.state).toBe('error');
    expect(repo.getSession(s.id)!.lastError).toContain('Could not resume the Codex conversation');
  });
});

describe('VendorRunner', () => {
  it('routes start() by opts.vendor (default claude)', () => {
    const claude = new FakeRunner(), codex = new FakeRunner(), opencode = new FakeRunner();
    const r = new VendorRunner({ claude, codex, opencode });
    r.start({ sessionId: 's1', cwd: '/w' });
    r.start({ sessionId: 's2', cwd: '/w', vendor: 'claude' });
    r.start({ sessionId: 's3', cwd: '/w', vendor: 'codex' });
    r.start({ sessionId: 's4', cwd: '/w', vendor: 'opencode' });
    expect(claude.starts.map((s) => s.opts.sessionId)).toEqual(['s1', 's2']);
    expect(codex.starts.map((s) => s.opts.sessionId)).toEqual(['s3']);
    expect(opencode.starts.map((s) => s.opts.sessionId)).toEqual(['s4']);
    expect(r.kind).toBe('cli');
  });
});
