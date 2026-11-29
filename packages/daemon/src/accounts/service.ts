import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { AccountDTO, AppSettingsDTO, RateLimitInfo } from '@af/shared';
import type { EventBus } from '../events/bus.ts';
import { AccountsRepo, DEFAULT_ACCOUNT_ID, DEFAULT_ACCOUNT_LABEL, type AccountRow } from '../store/accounts.ts';
import { AppError } from '../util/errors.ts';
import type { AuthCli, LoginProcess } from './auth.ts';
import { provisionAccountDir, removeAccountDir } from './provision.ts';

/** What SessionManager needs (kept narrow so manager tests use a tiny fake). */
export interface AccountPort {
  active(): { id: string; configDir: string | null };
  autoSwitch(): boolean;
  label(id: string): string;
  count(): number;
  recordUsage(id: string, info: RateLimitInfo): void;
  markLimited(id: string, info: RateLimitInfo): string;           // returns limitedUntil ISO
  pickTarget(fromId: string): { id: string; label: string } | null;
  setActive(id: string): void;
  earliestReset(): string | null;
}

export interface AccountServiceDeps {
  repo: AccountsRepo; bus: EventBus; auth: AuthCli; accountsRoot: string; claudeHome: string;
  now?: () => number; loginPollMs?: number; loginTimeoutMs?: number;
}

const FIVE_HOURS = 5 * 3600_000;
const K_ACTIVE = 'active_account_id', K_AUTO = 'auto_switch';

export class AccountService implements AccountPort {
  private logins = new Map<string, { proc: LoginProcess; timer: NodeJS.Timeout }>();
  /** Account → why its last login attempt failed (spec §4.2 step 4). In-memory: a daemon restart forgets it. */
  private loginErrors = new Map<string, string>();
  private now: () => number;
  constructor(private d: AccountServiceDeps) { this.now = d.now ?? Date.now; }

  async boot(): Promise<void> {
    this.d.repo.ensureDefault();
    await Promise.all(this.d.repo.list().map((a) => this.refreshAuth(a.id)));
  }

  // ── queries ───────────────────────────────────────────────
  private dto(r: AccountRow): AccountDTO {
    return { id: r.id, label: r.label, email: r.email, plan: r.plan, isDefault: r.id === DEFAULT_ACCOUNT_ID,
      loggedIn: r.loggedIn, loginPending: this.logins.has(r.id), sortOrder: r.sortOrder,
      fiveHour: r.fiveHour, week: r.week, usageAt: r.usageAt, limitedUntil: r.limitedUntil,
      loginError: this.loginErrors.get(r.id) ?? null };
  }
  list(): AccountDTO[] { return this.d.repo.list().map((r) => this.dto(r)); }
  get(id: string): AccountDTO | undefined { const r = this.d.repo.get(id); return r ? this.dto(r) : undefined; }
  count(): number { return this.d.repo.list().length; }
  label(id: string): string { return this.d.repo.get(id)?.label ?? id; }
  configDirOf(id: string): string | null { return this.d.repo.get(id)?.configDir ?? null; }
  private must(id: string): AccountRow {
    const r = this.d.repo.get(id);
    if (!r) throw new AppError(404, 'Account not found');
    return r;
  }

  settings(): AppSettingsDTO {
    const id = this.d.repo.getSetting(K_ACTIVE);
    return { activeAccountId: id && this.d.repo.get(id) ? id : DEFAULT_ACCOUNT_ID, autoSwitch: this.d.repo.getSetting(K_AUTO) !== 'false' };
  }
  autoSwitch(): boolean { return this.settings().autoSwitch; }
  active(): { id: string; configDir: string | null } {
    const id = this.settings().activeAccountId;
    return { id, configDir: this.configDirOf(id) };
  }

  private usable(r: AccountRow): boolean {
    return r.loggedIn && (!r.limitedUntil || Date.parse(r.limitedUntil) <= this.now());
  }

  // ── mutations ─────────────────────────────────────────────
  private publish(id: string): AccountDTO {
    const a = this.get(id)!;
    this.d.bus.publish({ t: 'account.updated', account: a });
    return a;
  }

  setSettings(p: { activeAccountId?: string; autoSwitch?: boolean }): AppSettingsDTO {
    if (p.activeAccountId !== undefined) {
      if (!this.must(p.activeAccountId).loggedIn) throw new AppError(400, 'Account chưa đăng nhập');
      this.d.repo.setSetting(K_ACTIVE, p.activeAccountId);
    }
    if (p.autoSwitch !== undefined) this.d.repo.setSetting(K_AUTO, String(p.autoSwitch));
    const s = this.settings();
    this.d.bus.publish({ t: 'settings.updated', settings: s });
    return s;
  }
  setActive(id: string): void { this.setSettings({ activeAccountId: id }); }

  create(): AccountDTO {
    const id = randomUUID();
    const dir = join(this.d.accountsRoot, id);
    provisionAccountDir(dir, this.d.claudeHome);
    this.d.repo.insert({ id, label: 'Account mới', configDir: dir });
    return this.publish(id);
  }

  private async refreshAuth(id: string): Promise<boolean> {
    const r = this.d.repo.get(id);
    if (!r) return false;
    const st = await this.d.auth.status(r.configDir);
    // Placeholder labels (new account, or the default account before we know its email) become the email.
    const labelIsPlaceholder = r.label === 'Account mới' || r.label === DEFAULT_ACCOUNT_LABEL;
    this.d.repo.update(id, { loggedIn: st.loggedIn, email: st.email ?? r.email, plan: st.plan ?? r.plan,
      ...(st.loggedIn && st.email && labelIsPlaceholder ? { label: st.email } : {}) });
    return st.loggedIn;
  }

  login(id: string): void {
    const r = this.must(id);
    if (this.logins.has(id)) throw new AppError(409, 'Account đang đăng nhập');
    this.loginErrors.delete(id);
    const proc = this.d.auth.login(r.configDir);
    const startedWall = Date.now();
    const poll = async () => {
      const entry = this.logins.get(id);
      if (!entry) return;
      const ok = await this.refreshAuth(id).catch(() => false);
      const timedOut = Date.now() - startedWall >= (this.d.loginTimeoutMs ?? 5 * 60_000);
      if (ok || timedOut) {
        clearTimeout(entry.timer);
        this.logins.delete(id);
        entry.proc.cancel();
        if (ok) this.loginErrors.delete(id);
        else this.loginErrors.set(id, 'Đăng nhập chưa hoàn tất');
        if (this.d.repo.get(id)) this.publish(id);
        return;
      }
      entry.timer = setTimeout(poll, this.d.loginPollMs ?? 2000);
    };
    this.logins.set(id, { proc, timer: setTimeout(poll, this.d.loginPollMs ?? 2000) });
    this.publish(id);
  }

  cancelLogins(): void {
    for (const [, e] of this.logins) { clearTimeout(e.timer); e.proc.cancel(); }
    this.logins.clear();
  }

  async logout(id: string): Promise<AccountDTO> {
    const r = this.must(id);
    await this.d.auth.logout(r.configDir);
    this.d.repo.update(id, { loggedIn: false });
    if (this.settings().activeAccountId === id) {
      const next = this.d.repo.list().find((a) => a.id !== id && a.loggedIn);
      if (next) this.setActive(next.id);
    }
    return this.publish(id);
  }

  remove(id: string, inUse: (id: string) => boolean): void {
    const r = this.must(id);
    if (id === DEFAULT_ACCOUNT_ID) throw new AppError(400, 'Không xoá được account mặc định');
    if (this.settings().activeAccountId === id) throw new AppError(409, 'Account đang dùng — chọn account khác trước khi xoá');
    if (inUse(id)) throw new AppError(409, 'Có session đang chạy bằng account này');
    const login = this.logins.get(id);
    if (login) { clearTimeout(login.timer); login.proc.cancel(); this.logins.delete(id); }
    if (r.configDir) removeAccountDir(r.configDir, this.d.accountsRoot);
    this.loginErrors.delete(id);
    this.d.repo.delete(id);
    this.d.bus.publish({ t: 'account.removed', accountId: id });
  }

  patch(id: string, p: { label?: string; move?: 'up' | 'down' }): AccountDTO {
    this.must(id);
    if (p.label !== undefined) this.d.repo.update(id, { label: p.label });
    if (p.move) {
      const all = this.d.repo.list();
      const i = all.findIndex((a) => a.id === id);
      const j = p.move === 'up' ? i - 1 : i + 1;
      if (j >= 0 && j < all.length) {
        const [a, b] = [all[i], all[j]];
        this.d.repo.update(a.id, { sortOrder: b.sortOrder });
        this.d.repo.update(b.id, { sortOrder: a.sortOrder });
        this.publish(b.id);
      }
    }
    return this.publish(id);
  }

  // ── usage + limits ────────────────────────────────────────
  recordUsage(id: string, info: RateLimitInfo): void {
    if (!this.d.repo.get(id)) return;
    this.d.repo.update(id, {
      ...(info.fiveHour ? { fiveHour: info.fiveHour } : {}),
      ...(info.week ? { week: info.week } : {}),
      usageAt: new Date(this.now()).toISOString(),
      ...(info.status === 'allowed' || info.status === 'allowed_warning' ? { limitedUntil: null } : {}),
    });
    this.publish(id);
  }

  markLimited(id: string, info: RateLimitInfo): string {
    const full = [info.fiveHour, info.week].filter((w) => w && w.used >= 1).map((w) => w!.resetsAt);
    const candidates = [info.resetsAt, ...full].filter((v): v is string => v != null);
    const until = candidates.length ? candidates.sort().at(-1)! : new Date(this.now() + FIVE_HOURS).toISOString();
    if (this.d.repo.get(id)) {
      this.d.repo.update(id, { limitedUntil: until,
        ...(info.fiveHour ? { fiveHour: info.fiveHour } : {}), ...(info.week ? { week: info.week } : {}) });
      this.publish(id);
    }
    return until;
  }

  pickTarget(fromId: string): { id: string; label: string } | null {
    const all = this.d.repo.list();
    const cur = all.find((a) => a.id === this.settings().activeAccountId);
    if (cur && cur.id !== fromId && this.usable(cur)) return { id: cur.id, label: cur.label };
    const i = all.findIndex((a) => a.id === fromId);
    for (let k = 1; k < all.length; k++) {
      const a = all[(i + k + all.length) % all.length];
      if (a.id !== fromId && this.usable(a)) return { id: a.id, label: a.label };
    }
    return null;
  }

  earliestReset(): string | null {
    return this.d.repo.list().filter((a) => a.loggedIn && a.limitedUntil).map((a) => a.limitedUntil!).sort()[0] ?? null;
  }
}
