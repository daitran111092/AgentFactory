import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { AccountsRepo } from '../src/store/accounts.ts';
import { EventBus } from '../src/events/bus.ts';
import { AccountService } from '../src/accounts/service.ts';
import type { AuthCli, AuthStatus } from '../src/accounts/auth.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { FakeRunner, tick } from './fake-runner.ts';
import { tmpDir } from './helpers.ts';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Terminal-mode auth (no exit to watch) whose `status` always says logged in — like an expired Keychain login. */
class TerminalAuth implements AuthCli {
  state = new Map<string, AuthStatus>();
  async status(d: string | null) { return this.state.get(d ?? '~') ?? { loggedIn: true, email: 'x@x.com', plan: 'pro' }; }
  login() { return { cancel: () => {} }; }
  async logout(d: string | null) { this.state.set(d ?? '~', { loggedIn: false, email: null, plan: null }); }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = async () => { for (let i = 0; i < 10; i++) await tick(); };
const FIN = (sid: string) => ({ t: 'turn.finished' as const, sessionId: sid, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, durationMs: 1, isError: false });

let svc: AccountService, mgr: SessionManager, runner: FakeRunner, repo: Repo, projectId: string;
beforeEach(async () => {
  const db = openDb(':memory:');
  repo = new Repo(db);
  const bus = new EventBus(repo);
  runner = new FakeRunner();
  svc = new AccountService({ repo: new AccountsRepo(db), bus, auth: new TerminalAuth(), codexAuth: new TerminalAuth(), accountsRoot: tmpDir('af-acc-'), claudeHome: tmpDir('af-home-'),
    loginPollMs: 5, loginTimeoutMs: 200, credentialsMtime: () => null });
  await svc.boot();
  mgr = new SessionManager({ repo, bus, runner, accounts: svc });
  projectId = repo.upsertProject('/work/web').id;
});

describe('terminal re-login without a credentials signal (final review #1)', () => {
  it('quiet re-login makes the expired account usable; a good turn clears it, an auth failure makes it unusable again', async () => {
    const b = svc.create();
    svc.login(b.id); await wait(30);                    // first login ends on the status poll
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.emit(FIN(s.id)); await settle();
    svc.markExpired(b.id);
    await expect(mgr.setAccount(s.id, b.id)).rejects.toMatchObject({ status: 400 });

    svc.login(b.id); await wait(30);                    // quiet end: nothing proves the login
    expect(svc.get(b.id)).toMatchObject({ authExpired: true, loginPending: false });
    expect(svc.setSettings({ activeAccountId: b.id }).activeAccountId).toBe(b.id);
    await mgr.setAccount(s.id, b.id);
    await mgr.send(s.id, { text: 'b' });
    expect(runner.last).toBeDefined();
    expect(repo.getSession(s.id)).toMatchObject({ accountId: b.id, accountPinned: true });
    runner.last.emit({ t: 'session.authFailed', sessionId: s.id });
    runner.last.emit(FIN(s.id)); await settle();       // the login did not take
    expect(svc.usability(b.id)).toBe('logged-out');
    await expect(mgr.setAccount(s.id, b.id)).rejects.toMatchObject({ status: 400 });

    svc.login(b.id); await wait(30);                    // try again; this time a turn proves it
    await mgr.send(s.id, { text: 'c' });
    runner.last.emit(FIN(s.id)); await settle();
    expect(svc.get(b.id)).toMatchObject({ authExpired: false, loginError: null });
    expect(svc.usability(b.id)).toBe('ok');
  });
});

describe('refreshMcp', () => {
  const URL1 = 'https://mcp.sentry.dev/mcp';
  const proj = (url?: string) => {
    const dir = tmpDir('af-mcpproj-');
    if (url) writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { sentry: { command: 'npx', args: ['-y', 'mcp-remote', url] } } }));
    return repo.upsertProject(dir).id;
  };

  it('suspends idle sessions whose project declares the url, leaves others live, defers busy ones', async () => {
    const a = mgr.create({ projectId: proj(URL1), prompt: { text: 'a' } });
    runner.last.emit(FIN(a.id));
    const other = mgr.create({ projectId: proj('https://other.test/mcp'), prompt: { text: 'o' } });
    runner.last.emit(FIN(other.id));
    const busy = mgr.create({ projectId: proj(URL1), prompt: { text: 'b' } });
    await settle();
    const done = await mgr.refreshMcp(URL1);
    expect(done).toContain(a.id);
    expect(done).not.toContain(other.id);
    expect(done).not.toContain(busy.id);
    expect(repo.getSession(a.id)?.state).toBe('suspended');
    expect(repo.getSession(other.id)?.state).not.toBe('suspended');
    expect(repo.getSession(busy.id)?.state).not.toBe('suspended');
    runner.last.emit(FIN(busy.id)); await settle();
    expect(repo.getSession(busy.id)?.state).toBe('suspended');
  });

  it('also suspends sessions whose url comes from ~/.claude.json user scope', async () => {
    const cj = join(tmpDir(), '.claude.json');
    writeFileSync(cj, JSON.stringify({ mcpServers: { u: { type: 'http', url: 'https://user.test/mcp' } } }));
    const prev = process.env.FACTORY_CLAUDE_JSON;
    process.env.FACTORY_CLAUDE_JSON = cj;
    try {
      const a = mgr.create({ projectId: proj(), prompt: { text: 'a' } });
      runner.last.emit(FIN(a.id));
      await settle();
      expect(await mgr.refreshMcp('https://user.test/mcp')).toEqual([a.id]);
    } finally { process.env.FACTORY_CLAUDE_JSON = prev; }
  });

  it('reconnect suspends one idle live session; a non-live id yields []', async () => {
    const a = mgr.create({ projectId: proj(), prompt: { text: 'a' } });
    runner.last.emit(FIN(a.id));
    await settle();
    expect(await mgr.reconnect(a.id)).toEqual([a.id]);
    expect(repo.getSession(a.id)?.state).toBe('suspended');
    expect(await mgr.reconnect('nope')).toEqual([]);
  });

  it('leaves Codex sessions alone: Codex never loads .mcp.json (M9)', async () => {
    const pid = proj(URL1);
    const cx = mgr.create({ projectId: pid, prompt: { text: 'x' }, vendor: 'codex' });
    runner.last.emit(FIN(cx.id));
    const cl = mgr.create({ projectId: pid, prompt: { text: 'c' }, vendor: 'claude' });
    runner.last.emit(FIN(cl.id));
    await settle();
    expect(repo.getSession(cx.id)?.vendor).toBe('codex');
    const done = await mgr.refreshMcp(URL1);
    expect(done).toEqual([cl.id]);
    expect(repo.getSession(cx.id)?.state).not.toBe('suspended');
  });
});
