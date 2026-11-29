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
import { AccountService } from '../src/accounts/service.ts';
import { UsagePoller } from '../src/accounts/probe.ts';
import type { AuthCli, AuthStatus } from '../src/accounts/auth.ts';
import { FakeRunner } from './fake-runner.ts';
import { tmpDir } from './helpers.ts';

const TOKEN = 'secret';
const H = { host: '127.0.0.1:4870', authorization: `Bearer ${TOKEN}` };
let app: FastifyInstance, accounts: AccountService, signedIn: Set<string | null>, probes: number;

beforeEach(async () => {
  const db = openDb(':memory:');
  const repo = new Repo(db); const bus = new EventBus(repo); const broker = new Broker(repo, bus); const runner = new FakeRunner();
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
  app = await buildServer({ cfg, token: TOKEN, repo, bus, broker, sessions, permissions, accounts, poller });
});
afterEach(async () => { accounts.cancelLogins(); await app.close(); });

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, payload: payload as any, headers: H });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('account routes', () => {
  it('requires the token', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/accounts', headers: { host: H.host } })).statusCode).toBe(401);
  });

  it('snapshot carries accounts and settings', async () => {
    const snap = (await call('GET', '/api/state')).json();
    expect(snap.accounts).toEqual([expect.objectContaining({ id: 'default', loggedIn: true })]);
    expect(snap.settings).toEqual({ activeAccountId: 'default', autoSwitch: true });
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
    expect((await call('PATCH', '/api/settings', { activeAccountId: id })).json()).toEqual({ activeAccountId: id, autoSwitch: true });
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
    expect(res.json().error).toMatch(/Account chưa đăng nhập/);
    await wait(10);
    expect(probes).toBe(0);
  });
});
