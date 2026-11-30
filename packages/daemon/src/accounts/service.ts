import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { isVendor, RELOGIN_CONFIRM_HINT, t as tr, type AccountDTO, type AppSettingsDTO, type RateLimitInfo, type Vendor } from '@af/shared';
import type { EventBus } from '../events/bus.ts';
import { AccountsRepo, CODEX_DEFAULT_ID, CODEX_DEFAULT_LABEL, DEFAULT_ACCOUNT_ID, DEFAULT_ACCOUNT_LABEL, OPENCODE_DEFAULT_ID, OPENCODE_DEFAULT_LABEL, type AccountRow } from '../store/accounts.ts';
import { AppError } from '../util/errors.ts';
import type { AuthCli, LoginProcess } from './auth.ts';
import { mkdirSync } from 'node:fs';
import { provisionAccountDir, provisionCodexDir, removeAccountDir } from './provision.ts';

/** What SessionManager needs (kept narrow so manager tests use a tiny fake). */
export interface AccountPort {
  /** The vendor's active account; id '' when that vendor has no account at all. */
  active(vendor?: Vendor): { id: string; configDir: string | null };
  autoSwitch(): boolean;
  label(id: string): string;
  /** Number of accounts, of `vendor` only when given (caps the auto-switch hops of a session). */
  count(vendor?: Vendor): number;
  recordUsage(id: string, info: RateLimitInfo): void;
  markLimited(id: string, info: RateLimitInfo): string;           // returns limitedUntil ISO
  pickTarget(fromId: string): { id: string; label: string } | null;
  setActive(id: string): void;
  earliestReset(vendor?: Vendor): string | null;
  vendorOf(id: string): Vendor | null;
  /** Is there any account of this vendor a session could launch on right now? */
  hasUsable(vendor: Vendor): boolean;
  configDirOf(id: string): string | null;
  /** Can a session be (re)launched on this account right now? null = no such account. */
  usability(id: string): 'ok' | 'limited' | 'logged-out' | null;
  /** Flag the account's login as expired; false if it already was (caller skips the notice). */
  markExpired(id: string): boolean;
  /** Clear the expired flag after a good turn on the account; false if it was not expired. */
  clearExpired(id: string): boolean;
  /** Vendor a new session runs on when neither the request nor the project's default account says. */
  defaultVendor(): Vendor;
  /** Remember the vendor picked on the New-session screen (spec §4). */
  setDefaultVendor(v: Vendor): void;
}

export interface AccountServiceDeps {
  repo: AccountsRepo; bus: EventBus; auth: AuthCli; accountsRoot: string; claudeHome: string;
  /** ~/.codex: source of the entries Codex account dirs share. Absent ⇒ Codex account dirs get no symlinks. */
  codexHome?: string;
  /** Codex login/status; absent ⇒ no codex binary found: no Codex accounts are offered or created. */
  codexAuth?: AuthCli;
  /** OpenCode login/status; absent ⇒ no opencode binary found: no OpenCode account is offered. */
  opencodeAuth?: AuthCli;
  now?: () => number; loginPollMs?: number; loginTimeoutMs?: number;
  /** Called after a verified successful login (main.ts: refresh that account's idle live sessions). */
  onLoggedIn?: (accountId: string) => void;
  /** mtime of the config dir's credentials file, null if none (terminal-mode re-login signal, spec §4). */
  credentialsMtime?: (configDir: string | null) => number | null;
}

/** `<configDir>/.credentials.json` mtime; null without a dir (default account: keychain) or file. */
export function credentialsMtime(configDir: string | null): number | null {
  if (!configDir) return null;
  try { return statSync(join(configDir, '.credentials.json')).mtimeMs; } catch { return null; }
}

const FIVE_HOURS = 5 * 3600_000;
const K_ACTIVE = 'active_account_id', K_ACTIVE_CODEX = 'active_codex_account_id', K_VENDOR = 'default_vendor', K_AUTO = 'auto_switch';

/** Placeholder labels written by earlier (Vietnamese) builds; still treated as placeholders. */
const LEGACY_PLACEHOLDER_LABELS = ['Account mới', 'Mặc định (~/.claude)', 'Mặc định (~/.codex)', 'Mặc định (~/.opencode)']; // legacy match

export class AccountService implements AccountPort {
  private logins = new Map<string, { proc: LoginProcess; timer: NodeJS.Timeout }>();
  /** Account → why its last login attempt failed (spec §4.2 step 4). In-memory: a daemon restart forgets it. */
  private loginErrors = new Map<string, string>();
  /** Expired accounts whose re-login ended quietly (nothing to verify it): usable again so a turn can prove the
   *  login (clearExpired) or refute it (markExpired). In-memory: a daemon restart forgets it. */
  private reloginAttempted = new Set<string>();
  private now: () => number;
  constructor(private d: AccountServiceDeps) { this.now = d.now ?? Date.now; }

  async boot(): Promise<void> {
    this.d.repo.ensureDefault();
    if (this.d.codexAuth) this.d.repo.ensureCodexDefault();
    if (this.d.opencodeAuth) this.d.repo.ensureOpencodeDefault();
    if (this.d.codexHome) for (const a of this.d.repo.list()) if (a.vendor === 'codex' && a.configDir) provisionCodexDir(a.configDir, this.d.codexHome);
    await Promise.all(this.d.repo.list().map((a) => this.refreshAuth(a.id)));
  }

  // ── queries ───────────────────────────────────────────────
  private dto(r: AccountRow): AccountDTO {
    return { id: r.id, vendor: r.vendor, label: r.label, email: r.email, plan: r.plan,
      isDefault: r.id === DEFAULT_ACCOUNT_ID || r.id === CODEX_DEFAULT_ID || r.id === OPENCODE_DEFAULT_ID,
      loggedIn: r.loggedIn, loginPending: this.logins.has(r.id), sortOrder: r.sortOrder,
      fiveHour: r.fiveHour, week: r.week, usageAt: r.usageAt, limitedUntil: r.limitedUntil,
      loginError: this.loginErrors.get(r.id) ?? null, authExpired: r.authExpired };
  }
  list(): AccountDTO[] { return this.d.repo.list().map((r) => this.dto(r)); }
  get(id: string): AccountDTO | undefined { const r = this.d.repo.get(id); return r ? this.dto(r) : undefined; }
  count(vendor?: Vendor): number { return this.d.repo.list().filter((a) => !vendor || a.vendor === vendor).length; }
  defaultVendor(): Vendor { return this.settings().defaultVendor; }
  setDefaultVendor(v: Vendor): void { this.setSettings({ defaultVendor: v }); }
  label(id: string): string { return this.d.repo.get(id)?.label ?? id; }
  vendorOf(id: string): Vendor | null { return this.d.repo.get(id)?.vendor ?? null; }
  /** Codex/OpenCode rows only exist when their auth CLI does (boot/create), so the fallback never runs them through claude. */
  private authOf(r: AccountRow): AuthCli {
    if (r.vendor === 'codex' && this.d.codexAuth) return this.d.codexAuth;
    if (r.vendor === 'opencode' && this.d.opencodeAuth) return this.d.opencodeAuth;
    return this.d.auth;
  }
  configDirOf(id: string): string | null { return this.d.repo.get(id)?.configDir ?? null; }
  private must(id: string): AccountRow {
    const r = this.d.repo.get(id);
    if (!r) throw new AppError(404, 'Account not found');
    return r;
  }

  /** The vendor's stored active account (else its default row), before any usability fallback; null if none. */
  private storedActive(vendor: Vendor): AccountRow | null {
    if (vendor === 'opencode') return this.d.repo.get(OPENCODE_DEFAULT_ID) ?? this.d.repo.list().find((a) => a.vendor === 'opencode') ?? null;
    const stored = this.d.repo.getSetting(vendor === 'codex' ? K_ACTIVE_CODEX : K_ACTIVE);
    const s = stored ? this.d.repo.get(stored) : undefined;
    return s?.vendor === vendor ? s : this.d.repo.get(vendor === 'codex' ? CODEX_DEFAULT_ID : DEFAULT_ACCOUNT_ID) ?? null;
  }
  /** Spec §4: the stored active account unless it is logged out, else the vendor's first usable one (by sortOrder),
   *  else the stored one anyway — so a new session never lands on a logged-out account while another one works.
   *  A merely rate-limited active account stays active: limits belong to the auto-switch (and its on/off toggle). */
  private effectiveActive(vendor: Vendor): string | null {
    const cur = this.storedActive(vendor);
    if (cur && !this.loggedOut(cur)) return cur.id;
    return this.d.repo.list().find((a) => a.vendor === vendor && this.usability(a.id) === 'ok')?.id ?? cur?.id ?? null;
  }
  /** Logged out (or expired, not awaiting its confirming turn) — the only state the active fallback skips. */
  private loggedOut(r: AccountRow): boolean { return this.usability(r.id) === 'logged-out'; }

  settings(): AppSettingsDTO {
    const stored = this.d.repo.getSetting(K_VENDOR);
    return { activeAccountId: this.effectiveActive('claude') ?? DEFAULT_ACCOUNT_ID, autoSwitch: this.d.repo.getSetting(K_AUTO) !== 'false', activeCodexAccountId: this.effectiveActive('codex'),
      defaultVendor: isVendor(stored) ? stored : 'claude' };
  }
  autoSwitch(): boolean { return this.settings().autoSwitch; }
  active(vendor: Vendor = 'claude'): { id: string; configDir: string | null } {
    if (vendor === 'opencode') return { id: this.storedActive('opencode')?.id ?? '', configDir: null };
    const s = this.settings();
    const id = vendor === 'codex' ? s.activeCodexAccountId ?? '' : s.activeAccountId;
    return { id, configDir: this.configDirOf(id) };
  }
  hasUsable(vendor: Vendor): boolean { return this.d.repo.list().some((a) => a.vendor === vendor && this.usable(a)); }

  private usable(r: AccountRow): boolean {
    return r.loggedIn && !r.authExpired && (!r.limitedUntil || Date.parse(r.limitedUntil) <= this.now());
  }
  /** Expired and not awaiting a confirming turn: no session, pin or switch may land on it. */
  private blockedExpired(r: AccountRow): boolean { return r.authExpired && !this.reloginAttempted.has(r.id); }
  usability(id: string): 'ok' | 'limited' | 'logged-out' | null {
    const r = this.d.repo.get(id);
    if (!r) return null;
    if (!r.loggedIn || this.blockedExpired(r)) return 'logged-out';
    return !r.limitedUntil || Date.parse(r.limitedUntil) <= this.now() ? 'ok' : 'limited';
  }

  /** Drops a quiet re-login attempt and its confirm hint; true if there was one. */
  private dropAttempt(id: string): boolean {
    if (!this.reloginAttempted.delete(id)) return false;
    if (this.loginErrors.get(id) === RELOGIN_CONFIRM_HINT) this.loginErrors.delete(id);
    return true;
  }

  // ── mutations ─────────────────────────────────────────────
  markExpired(id: string): boolean {
    const r = this.d.repo.get(id);
    if (!r) return false;
    // A quiet re-login refuted by the next turn counts as a new expiry (fresh notice).
    if (r.authExpired && !this.dropAttempt(id)) return false;
    this.d.repo.update(id, { authExpired: true });
    this.publish(id);
    return true;
  }

  private publish(id: string): AccountDTO {
    const a = this.get(id)!;
    this.d.bus.publish({ t: 'account.updated', account: a });
    return a;
  }

  setSettings(p: { activeAccountId?: string; activeCodexAccountId?: string; defaultVendor?: Vendor; autoSwitch?: boolean }): AppSettingsDTO {
    for (const [id, vendor, key] of [[p.activeAccountId, 'claude', K_ACTIVE], [p.activeCodexAccountId, 'codex', K_ACTIVE_CODEX]] as const) {
      if (id === undefined) continue;
      const t = this.must(id);
      if (t.vendor !== vendor) throw new AppError(400, tr('account.vendorMismatch'));
      if (!t.loggedIn) throw new AppError(400, tr('account.notLoggedIn'));
      if (this.blockedExpired(t)) throw new AppError(400, tr('account.loginExpired'));
      this.d.repo.setSetting(key, id);
    }
    if (p.defaultVendor !== undefined) this.d.repo.setSetting(K_VENDOR, isVendor(p.defaultVendor) ? p.defaultVendor : 'claude');
    if (p.autoSwitch !== undefined) this.d.repo.setSetting(K_AUTO, String(p.autoSwitch));
    const s = this.settings();
    this.d.bus.publish({ t: 'settings.updated', settings: s });
    return s;
  }
  setActive(id: string): void {
    const vendor = this.must(id).vendor;
    if (vendor === 'opencode') return; // one global OpenCode account: already active
    this.setSettings(vendor === 'codex' ? { activeCodexAccountId: id } : { activeAccountId: id });
  }

  create(vendor: Vendor = 'claude'): AccountDTO {
    if (vendor === 'opencode') throw new AppError(400, tr('opencode.accountsUnsupported'));
    if (vendor === 'codex' && !this.d.codexAuth) throw new AppError(400, tr('codex.notFound'));
    const id = randomUUID();
    const dir = join(this.d.accountsRoot, id);
    if (vendor === 'codex') { if (this.d.codexHome) provisionCodexDir(dir, this.d.codexHome); else mkdirSync(dir, { recursive: true }); } else provisionAccountDir(dir, this.d.claudeHome);
    this.d.repo.insert({ id, label: tr('account.newLabel'), configDir: dir, vendor });
    return this.publish(id);
  }

  private async refreshAuth(id: string): Promise<boolean> {
    const r = this.d.repo.get(id);
    if (!r) return false;
    const st = await this.authOf(r).status(r.configDir);
    // Placeholder labels (new account, or a default account before we know its email) become the email.
    const labelIsPlaceholder = r.label === tr('account.newLabel') || LEGACY_PLACEHOLDER_LABELS.includes(r.label)
      || r.label === DEFAULT_ACCOUNT_LABEL || r.label === CODEX_DEFAULT_LABEL || r.label === OPENCODE_DEFAULT_LABEL;
    this.d.repo.update(id, { loggedIn: st.loggedIn, email: st.email ?? r.email, plan: st.plan ?? r.plan,
      ...(st.loggedIn && st.email && labelIsPlaceholder ? { label: st.email } : {}) });
    return st.loggedIn;
  }

  /** Spec §4: an account that was logged in (or expired) at start only completes when the spawned `auth login`
   *  exits 0 — its `auth status` already says loggedIn. Terminal mode (no exit to watch) polls status and, when a
   *  credentials file exists, also waits for its mtime to change; without one (macOS Keychain) nothing proves a
   *  new login, so the login just ends quietly and the expired flag clears on the account's next good turn.
   *  A first login may also end on the status poll. */
  login(id: string): void {
    const r = this.must(id);
    if (this.logins.has(id)) throw new AppError(409, tr('account.loggingIn'));
    this.dropAttempt(id);
    this.loginErrors.delete(id);
    const relogin = r.loggedIn || r.authExpired;
    const mtimeOf = this.d.credentialsMtime ?? credentialsMtime;
    const proc = this.authOf(r).login(r.configDir);
    const waitExit = relogin && !!proc.done;
    const mtime0 = relogin && !proc.done ? mtimeOf(r.configDir) : null;
    const unverifiable = relogin && !proc.done && mtime0 === null;
    const startedWall = Date.now();
    const finish = async (outcome: 'ok' | 'fail' | 'quiet', refresh: boolean) => {
      const entry = this.logins.get(id);
      if (!entry || entry.proc !== proc) return;            // already finished, timed out or cancelled
      if (outcome === 'ok' && refresh) await this.refreshAuth(id).catch(() => false);
      if (this.logins.get(id) !== entry) return;
      clearTimeout(entry.timer);
      this.logins.delete(id);
      proc.cancel();
      if (!this.d.repo.get(id)) return;
      if (outcome === 'fail') { this.loginErrors.set(id, tr('account.loginIncomplete')); this.publish(id); return; }
      if (outcome === 'quiet') {                           // flag kept: the next turn decides (spec §4)
        const cur = this.d.repo.get(id)!;
        if (cur.authExpired) { this.reloginAttempted.add(id); this.loginErrors.set(id, RELOGIN_CONFIRM_HINT); }
        this.publish(id);
        return;
      }
      this.loginErrors.delete(id);
      this.d.repo.update(id, { authExpired: false });
      // Mirrors logout(): a vendor whose active account is logged out moves onto the account just logged in
      // (a merely limited active account is the user's choice and the auto-switch's business — left alone).
      const now = this.d.repo.get(id)!, cur = this.storedActive(now.vendor);
      if (this.usable(now) && (!cur || this.loggedOut(cur))) this.setActive(id);
      this.publish(id);
      this.d.onLoggedIn?.(id);
    };
    const poll = async () => {
      const entry = this.logins.get(id);
      if (!entry || entry.proc !== proc) return;
      const ok = !waitExit && await this.refreshAuth(id).catch(() => false)
        && (mtime0 === null || mtimeOf(r.configDir) !== mtime0);
      if (ok) return finish(unverifiable ? 'quiet' : 'ok', false);
      if (Date.now() - startedWall >= (this.d.loginTimeoutMs ?? 5 * 60_000)) return finish('fail', false);
      if (this.logins.get(id) === entry) entry.timer = setTimeout(poll, this.d.loginPollMs ?? 2000);
    };
    this.logins.set(id, { proc, timer: setTimeout(poll, this.d.loginPollMs ?? 2000) });
    // Success = exit 0 by design (spec §4), even if the refreshAuth that follows disagrees.
    void proc.done?.then((ok) => finish(ok ? 'ok' : 'fail', true));
    this.publish(id);
  }

  /** The account just completed a good main turn: its login works again. false if it was not expired. */
  clearExpired(id: string): boolean {
    const r = this.d.repo.get(id);
    if (!r || !r.authExpired) return false;
    this.dropAttempt(id);
    this.d.repo.update(id, { authExpired: false });
    this.publish(id);
    return true;
  }

  cancelLogins(): void {
    for (const [, e] of this.logins) { clearTimeout(e.timer); e.proc.cancel(); }
    this.logins.clear();
  }

  async logout(id: string): Promise<AccountDTO> {
    const r = this.must(id);
    if (r.vendor === 'opencode') throw new AppError(400, tr('opencode.logoutUnsupported'));
    await this.authOf(r).logout(r.configDir);
    const wasActive = this.active(r.vendor).id === id;
    this.d.repo.update(id, { loggedIn: false });
    this.dropAttempt(id);
    if (wasActive) {
      const next = this.d.repo.list().find((a) => a.vendor === r.vendor && a.id !== id && this.usable(a));
      if (next) this.setActive(next.id);
    }
    return this.publish(id);
  }

  remove(id: string, inUse: (id: string) => boolean): void {
    const r = this.must(id);
    if (id === DEFAULT_ACCOUNT_ID || id === CODEX_DEFAULT_ID || id === OPENCODE_DEFAULT_ID) throw new AppError(400, tr('account.cannotDeleteDefault'));
    if (this.active(r.vendor).id === id) throw new AppError(409, tr('account.deleteActive'));
    if (inUse(id)) throw new AppError(409, tr('account.deleteBusy'));
    const login = this.logins.get(id);
    if (login) { clearTimeout(login.timer); login.proc.cancel(); this.logins.delete(id); }
    if (r.configDir) removeAccountDir(r.configDir, this.d.accountsRoot);
    this.loginErrors.delete(id);
    this.reloginAttempted.delete(id);
    this.d.repo.delete(id);
    this.d.bus.publish({ t: 'account.removed', accountId: id });
  }

  patch(id: string, p: { label?: string; move?: 'up' | 'down' }): AccountDTO {
    this.must(id);
    if (p.label !== undefined) this.d.repo.update(id, { label: p.label });
    if (p.move) {
      // The UI lists each vendor as its own group: moving only swaps with a neighbour of the same vendor.
      const vendor = this.d.repo.get(id)!.vendor;
      const all = this.d.repo.list().filter((a) => a.vendor === vendor);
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
    const vendor = this.vendorOf(fromId);
    if (!vendor) return null;
    const all = this.d.repo.list().filter((a) => a.vendor === vendor);
    const cur = all.find((a) => a.id === this.active(vendor).id);
    if (cur && cur.id !== fromId && this.usable(cur)) return { id: cur.id, label: cur.label };
    const i = all.findIndex((a) => a.id === fromId);
    for (let k = 1; k < all.length; k++) {
      const a = all[(i + k + all.length) % all.length];
      if (a.id !== fromId && this.usable(a)) return { id: a.id, label: a.label };
    }
    return null;
  }

  earliestReset(vendor: Vendor = 'claude'): string | null {
    return this.d.repo.list().filter((a) => a.vendor === vendor && a.loggedIn && a.limitedUntil).map((a) => a.limitedUntil!).sort()[0] ?? null;
  }
}
