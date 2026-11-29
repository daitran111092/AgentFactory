import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { AccountsRepo } from '../src/store/accounts.ts';
import { EventBus } from '../src/events/bus.ts';
import { Broker } from '../src/interactions/broker.ts';
import { PermissionService } from '../src/interactions/permission.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { buildServer } from '../src/http/server.ts';
import { loadConfig } from '../src/config.ts';
import { WorldModel } from '../src/world/model.ts';
import { WatcherPool } from '../src/watch/watcher.ts';
import { AccountService } from '../src/accounts/service.ts';
import { UsagePoller } from '../src/accounts/probe.ts';
import type { AuthCli, AuthStatus } from '../src/accounts/auth.ts';
import { FakeRunner } from './fake-runner.ts';
import { tmpDir } from './helpers.ts';

const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };
let app: FastifyInstance, repo: Repo, watcherPool: WatcherPool, accounts: AccountService, signedIn: Set<string | null>, probes: number;

beforeEach(async () => {
  const db = openDb(':memory:');
  repo = new Repo(db); const bus = new EventBus(repo); const broker = new Broker(repo, bus); const runner = new FakeRunner();
  signedIn = new Set([null]); probes = 0;
  const auth: AuthCli = {
    status: async (d): Promise<AuthStatus> => (signedIn.has(d) ? { loggedIn: true, email: `${d ?? 'main'}@x`, plan: 'pro' } : { loggedIn: false, email: null, plan: null }),
    login: (d) => { signedIn.add(d); return { cancel() {} }; },
    logout: async (d) => { signedIn.delete(d); },
  };
  accounts = new AccountService({ repo: new AccountsRepo(db), bus, auth, accountsRoot: tmpDir(), claudeHome: tmpDir(), loginPollMs: 50 });
  await accounts.boot();
  const poller = new UsagePoller({ accounts, probe: async () => { probes++; return null; } });
  const sessions = new SessionManager({ repo, bus, runner, accounts });
  const permissions = new PermissionService({ repo, broker, onWaiting: () => {}, agentRefOf: () => 'main' });
  const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir() }), uiDir: null };
  const world = new WorldModel({ bus, broker, repo });
  watcherPool = new WatcherPool({ world, repo });
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, world, watcherPool, accounts, poller });
});
afterEach(async () => { accounts.cancelLogins(); await watcherPool.stopAll(); await app.close(); });

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, payload: payload as any, headers: H });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('account routes', () => {
  it('POST /api/accounts validates vendor; codex is refused without a codex CLI', async () => {
    expect((await call('POST', '/api/accounts', { vendor: 'gemini' })).statusCode).toBe(400);
    expect((await call('POST', '/api/accounts', { vendor: 'codex' })).statusCode).toBe(400);
    const r = await call('POST', '/api/accounts');
    expect(r.statusCode).toBe(201);
    expect(r.json().vendor).toBe('claude');
  });
  it('PATCH project accountId sets / clears the default and refuses unknown ids', async () => {
    const p = repo.upsertProject('/work/web');
    const id = accounts.list()[0].id;
    expect((await call('PATCH', `/api/projects/${p.id}`, { accountId: id })).json().accountId).toBe(id);
    expect((await call('PATCH', `/api/projects/${p.id}`, { accountId: 'nope' })).statusCode).toBe(400);
    expect((await call('PATCH', `/api/projects/${p.id}`, { accountId: null })).json().accountId).toBe(null);
  });

  it('requires the token', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/accounts', headers: { host: H.host } })).statusCode).toBe(401);
  });

  it('PATCH settings ignores the removed blockedMcpServers field', async () => {
    const r = await call('PATCH', '/api/settings', { autoSwitch: true, blockedMcpServers: ['x'] });
    expect(r.statusCode).toBe(200);
    expect(r.json()).not.toHaveProperty('blockedMcpServers');
    expect((await call('GET', '/api/state')).json().settings).not.toHaveProperty('blockedMcpServers');
  });

  it('snapshot carries accounts and settings', async () => {
    const snap = (await call('GET', '/api/state')).json();
    expect(snap.accounts).toEqual([expect.objectContaining({ id: 'default', loggedIn: true })]);
    expect(snap.settings).toEqual({ activeAccountId: 'default', autoSwitch: true, activeCodexAccountId: null, defaultVendor: 'claude' });
  });

  it('create → login → select → delete flow with the right status codes', async () => {
    const created = await call('POST', '/api/accounts');
    expect(created.statusCode).toBe(201);
    const id = created.json().id;
    expect((await call('PATCH', '/api/settings', { activeAccountId: id })).statusCode).toBe(400);
    expect((await call('POST', `/api/accounts/${id}/login`)).statusCode).toBe(202);
    expect((await call('POST', `/api/accounts/${id}/login`)).statusCode).toBe(409);
    await wait(150);
    expect((await call('GET', '/api/accounts')).json().find((a: any) => a.id === id)).toMatchObject({ loggedIn: true, loginPending: false });
    expect((await call('PATCH', '/api/settings', { activeAccountId: id })).json()).toEqual({ activeAccountId: id, autoSwitch: true, activeCodexAccountId: null, defaultVendor: 'claude' });
    expect((await call('DELETE', `/api/accounts/${id}`)).statusCode).toBe(409);
    await call('PATCH', '/api/settings', { activeAccountId: 'default' });
    expect((await call('DELETE', `/api/accounts/${id}`)).statusCode).toBe(204);
    expect((await call('DELETE', '/api/accounts/default')).statusCode).toBe(400);
    expect((await call('DELETE', '/api/accounts/nope')).statusCode).toBe(404);
  });

  it('validates bodies', async () => {
    expect((await call('PATCH', '/api/settings', { autoSwitch: 'yes' })).statusCode).toBe(400);
    expect((await call('PATCH', '/api/settings', {})).statusCode).toBe(400);
    expect((await call('PATCH', '/api/accounts/default', { move: 'sideways' })).statusCode).toBe(400);
    expect((await call('PATCH', '/api/accounts/default', { label: '  ' })).statusCode).toBe(400);
    expect((await call('PATCH', '/api/accounts/default', { label: 'Công ty' })).json().label).toBe('Công ty');
  });

  it('refresh-usage triggers a probe', async () => {
    expect((await call('POST', '/api/accounts/default/refresh-usage')).statusCode).toBe(202);
    await wait(10);
    expect(probes).toBe(1);
  });

  it('refresh-usage on a logged-out account is a 409 and does not probe (spec §4.4)', async () => {
    const id = (await call('POST', '/api/accounts')).json().id;
    const res = await call('POST', `/api/accounts/${id}/refresh-usage`);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/Account is not logged in/);
    await wait(10);
    expect(probes).toBe(0);
  });
});

describe('sessions × vendor routes', () => {
  it('POST /api/sessions validates vendor; codex without a Codex account is a 400', async () => {
    const p = repo.upsertProject('/work/web');
    const bad = await call('POST', '/api/sessions', { projectId: p.id, text: 'hi', vendor: 'x' });
    expect(bad.statusCode).toBe(400);
    const none = await call('POST', '/api/sessions', { projectId: p.id, text: 'hi', vendor: 'codex' });
    expect(none.statusCode).toBe(400);
    expect(none.json().error).toBe('No logged-in Codex account');
    const ok = await call('POST', '/api/sessions', { projectId: p.id, text: 'hi', vendor: 'claude' });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().vendor).toBe('claude');
  });
});

describe('Codex accounts × sessions routes', () => {
  let capp: FastifyInstance, crepo: Repo, cpool: WatcherPool, caccounts: AccountService, crunner: FakeRunner;
  beforeEach(async () => {
    const db = openDb(':memory:');
    crepo = new Repo(db); const bus = new EventBus(crepo); const broker = new Broker(crepo, bus); crunner = new FakeRunner();
    const loggedIn: AuthCli = {
      status: async (): Promise<AuthStatus> => ({ loggedIn: true, email: 'x@x', plan: 'plus' }),
      login: () => ({ cancel() {} }), logout: async () => {},
    };
    caccounts = new AccountService({ repo: new AccountsRepo(db), bus, auth: loggedIn, codexAuth: loggedIn, accountsRoot: tmpDir(), claudeHome: tmpDir(), loginPollMs: 10 });
    await caccounts.boot();
    const poller = new UsagePoller({ accounts: caccounts, probe: async () => null });
    const sessions = new SessionManager({ repo: crepo, bus, runner: crunner, accounts: caccounts });
    const permissions = new PermissionService({ repo: crepo, broker, onWaiting: () => {}, agentRefOf: () => 'main' });
    const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir() }), uiDir: null };
    const world = new WorldModel({ bus, broker, repo: crepo });
    cpool = new WatcherPool({ world, repo: crepo });
    capp = await buildServer({ cfg, token: TOKEN, repo: crepo, bus, broker, sessions, permissions, world, watcherPool: cpool, accounts: caccounts, poller });
  });
  afterEach(async () => { caccounts.cancelLogins(); await cpool.stopAll(); await capp.close(); });
  const ccall = (method: 'POST' | 'PATCH', url: string, payload?: unknown) => capp.inject({ method, url, payload: payload as any, headers: H });

  it('PATCH /api/projects/:id accepts a Codex account as the project default', async () => {
    const p = crepo.upsertProject('/work/web');
    const r = await ccall('PATCH', `/api/projects/${p.id}`, { accountId: 'codex-default' });
    expect(r.statusCode).toBe(200);
    expect(r.json().accountId).toBe('codex-default');
  });

  it('POST /api/sessions {vendor:codex} runs on Codex and remembers it as defaultVendor', async () => {
    const p = crepo.upsertProject('/work/web');
    const r = await ccall('POST', '/api/sessions', { projectId: p.id, text: 'hi', vendor: 'codex', permissionMode: 'plan' });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ vendor: 'codex', accountId: 'codex-default', permissionMode: 'default' });
    expect(crunner.starts[0].opts.vendor).toBe('codex');
    expect(caccounts.settings().defaultVendor).toBe('codex');
  });

  it('POST /api/sessions remembers only an explicit body vendor', async () => {
    const p = crepo.upsertProject('/work/web');
    await ccall('POST', '/api/sessions', { projectId: p.id, text: 'hi', vendor: 'codex' });
    expect(caccounts.settings().defaultVendor).toBe('codex');
    crepo.setProjectAccount(p.id, 'default'); // implicit → Claude via the project default; not remembered
    const r = await ccall('POST', '/api/sessions', { projectId: p.id, text: 'hi' });
    expect(r.json().vendor).toBe('claude');
    expect(caccounts.settings().defaultVendor).toBe('codex');
    await ccall('POST', '/api/sessions', { projectId: p.id, text: 'hi', vendor: 'claude' });
    expect(caccounts.settings().defaultVendor).toBe('claude');
  });

  it('PATCH /api/settings switches the active Codex account and the default vendor (C1)', async () => {
    const c2 = (await ccall('POST', '/api/accounts', { vendor: 'codex' })).json();
    expect((await ccall('POST', `/api/accounts/${c2.id}/login`)).statusCode).toBe(202);
    await new Promise((r) => setTimeout(r, 60));
    expect(caccounts.get(c2.id)!.loggedIn).toBe(true);
    const r = await ccall('PATCH', '/api/settings', { activeCodexAccountId: c2.id });
    expect(r.json().error).toBeUndefined();
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ activeCodexAccountId: c2.id, activeAccountId: 'default' });
    expect(caccounts.active('codex').id).toBe(c2.id);
    const cross = await ccall('PATCH', '/api/settings', { activeCodexAccountId: 'default' });
    expect(cross.statusCode).toBe(400);
    expect(cross.json().error).toBe('Account belongs to a different vendor');
    expect((await ccall('PATCH', '/api/settings', { activeCodexAccountId: 'nope' })).statusCode).toBe(404);
    expect((await ccall('PATCH', '/api/settings', { activeCodexAccountId: 3 })).statusCode).toBe(400);
    const v = await ccall('PATCH', '/api/settings', { defaultVendor: 'codex' });
    expect(v.statusCode).toBe(200);
    expect(v.json().defaultVendor).toBe('codex');
    expect((await ccall('PATCH', '/api/settings', { defaultVendor: 'gemini' })).statusCode).toBe(400);
  });

  it('count(vendor) counts that vendor only; count() counts all', () => {
    expect([caccounts.count(), caccounts.count('claude'), caccounts.count('codex')]).toEqual([2, 1, 1]);
  });
});
