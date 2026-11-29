import type { FastifyInstance } from 'fastify';
import type { AccountService } from '../accounts/service.ts';
import type { UsagePoller } from '../accounts/probe.ts';
import type { SessionManager } from '../sessions/manager.ts';
import { t } from '@af/shared';
import { AppError, bad, obj } from '../util/errors.ts';

type P = { Params: { id: string } };

export function registerAccountRoutes(app: FastifyInstance, d: { accounts: AccountService; poller: UsagePoller; sessions: SessionManager }): void {
  const must = (id: string) => { if (!d.accounts.get(id)) throw new AppError(404, 'Account not found'); };

  app.get('/api/accounts', async () => d.accounts.list());
  app.post('/api/accounts', async (req, reply) => {
    const { vendor = 'claude' } = obj(req.body ?? {});
    if (vendor !== 'claude' && vendor !== 'codex') throw bad("vendor must be 'claude' or 'codex'");
    return reply.code(201).send(d.accounts.create(vendor));
  });
  app.post<P>('/api/accounts/:id/login', async (req, reply) => { d.accounts.login(req.params.id); return reply.code(202).send(); });
  app.post<P>('/api/accounts/:id/logout', async (req) => d.accounts.logout(req.params.id));
  app.post<P>('/api/accounts/:id/refresh-usage', async (req, reply) => {
    must(req.params.id);
    // Spec §4.4: a manual refresh only makes sense for a logged-in account (a probe would just fail).
    if (!d.accounts.get(req.params.id)!.loggedIn) throw new AppError(409, t('account.notLoggedIn'));
    void d.poller.refresh(req.params.id);
    return reply.code(202).send();
  });
  app.patch<P>('/api/accounts/:id', async (req) => {
    const b = obj(req.body);
    const p: { label?: string; move?: 'up' | 'down' } = {};
    if (b.label !== undefined) { if (typeof b.label !== 'string' || !b.label.trim()) throw bad('label must be a non-empty string'); p.label = b.label.trim(); }
    if (b.move !== undefined) { if (b.move !== 'up' && b.move !== 'down') throw bad("move must be 'up' or 'down'"); p.move = b.move; }
    if (!Object.keys(p).length) throw bad('nothing to change');
    return d.accounts.patch(req.params.id, p);
  });
  app.delete<P>('/api/accounts/:id', async (req, reply) => {
    d.accounts.remove(req.params.id, (id) => d.sessions.accountInUse(id));
    return reply.code(204).send();
  });
  app.get('/api/settings', async () => d.accounts.settings());
  app.patch('/api/settings', async (req) => {
    const b = obj(req.body);
    const p: { activeAccountId?: string; activeCodexAccountId?: string; defaultVendor?: 'claude' | 'codex'; autoSwitch?: boolean } = {};
    if (b.activeAccountId !== undefined) { if (typeof b.activeAccountId !== 'string') throw bad('activeAccountId must be a string'); must(b.activeAccountId); p.activeAccountId = b.activeAccountId; }
    if (b.activeCodexAccountId !== undefined) {
      if (typeof b.activeCodexAccountId !== 'string') throw bad('activeCodexAccountId must be a string');
      must(b.activeCodexAccountId); p.activeCodexAccountId = b.activeCodexAccountId;
    }
    if (b.defaultVendor !== undefined) { if (b.defaultVendor !== 'claude' && b.defaultVendor !== 'codex') throw bad("defaultVendor must be 'claude' or 'codex'"); p.defaultVendor = b.defaultVendor; }
    if (b.autoSwitch !== undefined) { if (typeof b.autoSwitch !== 'boolean') throw bad('autoSwitch must be a boolean'); p.autoSwitch = b.autoSwitch; }
    if (!Object.keys(p).length) throw bad('nothing to change');
    return d.accounts.setSettings(p);
  });
}
