import { isVendor, t, type UsageWindow, type Vendor } from '@af/shared';
import type { Db } from './db.ts';
import { AppError } from '../util/errors.ts';

export const DEFAULT_ACCOUNT_ID = 'default';
export const DEFAULT_ACCOUNT_LABEL = t('account.defaultLabel');
/** The Codex CLI's own login (~/.codex); only present when a codex binary was found. */
export const CODEX_DEFAULT_ID = 'codex-default';
export const CODEX_DEFAULT_LABEL = t('account.codexDefaultLabel');
/** The OpenCode CLI's own credentials (global); only present when an opencode binary was found. */
export const OPENCODE_DEFAULT_ID = 'opencode-default';
export const OPENCODE_DEFAULT_LABEL = t('account.opencodeDefaultLabel');

export interface AccountRow {
  id: string; vendor: Vendor; label: string; configDir: string | null; email: string | null; plan: string | null;
  loggedIn: boolean; sortOrder: number; fiveHour: UsageWindow | null; week: UsageWindow | null;
  usageAt: string | null; limitedUntil: string | null; authExpired: boolean; createdAt: string;
}
export type AccountPatch = Partial<Pick<AccountRow, 'label' | 'email' | 'plan' | 'loggedIn' | 'sortOrder' | 'fiveHour' | 'week' | 'usageAt' | 'limitedUntil' | 'authExpired'>>;
type Row = Record<string, any>;

const win = (used: unknown, at: unknown): UsageWindow | null =>
  typeof used === 'number' && typeof at === 'string' ? { used, resetsAt: at } : null;
const toRow = (r: Row): AccountRow => ({
  id: r.id, vendor: isVendor(r.vendor) ? r.vendor : 'claude', label: r.label, configDir: r.config_dir ?? null, email: r.email ?? null, plan: r.plan ?? null,
  loggedIn: !!r.logged_in, sortOrder: r.sort_order,
  fiveHour: win(r.five_hour_used, r.five_hour_resets_at), week: win(r.week_used, r.week_resets_at),
  usageAt: r.usage_at ?? null, limitedUntil: r.limited_until ?? null, authExpired: !!r.auth_expired, createdAt: r.created_at,
});

export class AccountsRepo {
  constructor(private db: Db, private now = () => new Date().toISOString()) {}

  ensureDefault(): AccountRow {
    const found = this.get(DEFAULT_ACCOUNT_ID);
    if (found) return found;
    this.db.prepare('INSERT INTO accounts (id, label, config_dir, sort_order, created_at) VALUES (?, ?, NULL, 0, ?)')
      .run(DEFAULT_ACCOUNT_ID, DEFAULT_ACCOUNT_LABEL, this.now());
    return this.get(DEFAULT_ACCOUNT_ID)!;
  }
  ensureCodexDefault(): AccountRow {
    const found = this.get(CODEX_DEFAULT_ID);
    if (found) return found;
    return this.insert({ id: CODEX_DEFAULT_ID, label: CODEX_DEFAULT_LABEL, configDir: null, vendor: 'codex' });
  }
  ensureOpencodeDefault(): AccountRow {
    const found = this.get(OPENCODE_DEFAULT_ID);
    if (found) return found;
    return this.insert({ id: OPENCODE_DEFAULT_ID, label: OPENCODE_DEFAULT_LABEL, configDir: null, vendor: 'opencode' });
  }
  list(): AccountRow[] {
    return (this.db.prepare('SELECT * FROM accounts ORDER BY sort_order, created_at').all() as Row[]).map(toRow);
  }
  get(id: string): AccountRow | undefined {
    const r = this.db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as Row | undefined;
    return r ? toRow(r) : undefined;
  }
  insert(a: { id: string; label: string; configDir: string | null; vendor?: Vendor }): AccountRow {
    const max = (this.db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM accounts').get() as Row).m as number;
    this.db.prepare('INSERT INTO accounts (id, vendor, label, config_dir, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(a.id, a.vendor ?? 'claude', a.label, a.configDir, max + 1, this.now());
    return this.get(a.id)!;
  }
  update(id: string, patch: AccountPatch): AccountRow {
    const cols: [string, unknown][] = [];
    if (patch.label !== undefined) cols.push(['label', patch.label]);
    if (patch.email !== undefined) cols.push(['email', patch.email]);
    if (patch.plan !== undefined) cols.push(['plan', patch.plan]);
    if (patch.loggedIn !== undefined) cols.push(['logged_in', patch.loggedIn ? 1 : 0]);
    if (patch.sortOrder !== undefined) cols.push(['sort_order', patch.sortOrder]);
    if (patch.fiveHour !== undefined) cols.push(['five_hour_used', patch.fiveHour?.used ?? null], ['five_hour_resets_at', patch.fiveHour?.resetsAt ?? null]);
    if (patch.week !== undefined) cols.push(['week_used', patch.week?.used ?? null], ['week_resets_at', patch.week?.resetsAt ?? null]);
    if (patch.usageAt !== undefined) cols.push(['usage_at', patch.usageAt]);
    if (patch.limitedUntil !== undefined) cols.push(['limited_until', patch.limitedUntil]);
    if (patch.authExpired !== undefined) cols.push(['auth_expired', patch.authExpired ? 1 : 0]);
    if (cols.length) {
      const res = this.db.prepare(`UPDATE accounts SET ${cols.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ?`)
        .run(...(cols.map(([, v]) => v) as any[]), id);
      if (res.changes === 0) throw new AppError(404, `Account not found: ${id}`);
    }
    const row = this.get(id);
    if (!row) throw new AppError(404, `Account not found: ${id}`);
    return row;
  }
  delete(id: string): boolean {
    return this.db.prepare('DELETE FROM accounts WHERE id = ?').run(id).changes > 0;
  }
  getSetting(key: string): string | undefined {
    const r = this.db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as Row | undefined;
    return r?.value;
  }
  setSetting(key: string, value: string): void {
    this.db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }
}
