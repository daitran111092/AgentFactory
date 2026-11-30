import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { awaitsReloginConfirm, type AccountDTO, type AppSettingsDTO, type UsageWindow, type Vendor, t, VENDOR_LABELS } from '@af/shared';
import { Api } from '../api.ts';
import { fmtCountdown, fmtPct, fmtReset, isLimited, level, remaining } from './usageLevel.ts';

interface Props { accounts: Record<string, AccountDTO>; settings: AppSettingsDTO | null; now?: number }

/** Account name; double-click or ✎ turns it into an input (Enter saves, Esc / blur-unchanged cancels). */
function AccountName({ a }: { a: AccountDTO }) {
  const [draft, setDraft] = useState<string | null>(null);
  const save = () => {
    const v = draft?.trim();
    setDraft(null);
    if (v && v !== a.label) Api.patchAccount(a.id, { label: v }).catch(() => {});
  };
  if (draft !== null) {
    return (
      <input className="account-name acct-rename" data-testid="account-rename-input" aria-label={t('account.name')} autoFocus
        value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={save}
        onKeyDown={(e) => { if (e.key === 'Enter') save(); else if (e.key === 'Escape') setDraft(null); }} />
    );
  }
  // A renamed account still shows its email in the tooltip.
  const title = a.email && a.email !== a.label ? `${a.label} (${a.email})` : a.label;
  return (
    <>
      <b className="account-name" title={title} onDoubleClick={() => setDraft(a.label)}>{a.label}</b>
      <button type="button" className="icon-btn sm acct-rename-btn" data-testid="account-rename" aria-label={t('account.rename')} title={t('account.rename')}
        onClick={() => setDraft(a.label)}>✎</button>
    </>
  );
}

/** "(2h 09m)": the countdown with zero-padded minutes; '' once the reset has passed. */
const fmtLeft = (iso: string, now: number) => fmtCountdown(iso, now).replace(/ (\d)m\)$/, ' 0$1m)');

/** "15:40 (2h 09m)": reset clock time plus the countdown. */
export function fmtResetFull(iso: string, now: number): string {
  const left = fmtLeft(iso, now);
  return `${fmtReset(iso, now)}${left ? ` ${left}` : ''}`;
}

const VENDOR: Record<Vendor, { glyph: string; name: string }> = {
  claude: { glyph: '✳', name: VENDOR_LABELS.claude },
  codex: { glyph: '>_', name: VENDOR_LABELS.codex },
  opencode: { glyph: '{}', name: VENDOR_LABELS.opencode },
};

/** Corner mark telling Claude and Codex accounts apart (card corner, dock ring, dialog row). */
export function VendorMark({ vendor, compact = false }: { vendor: Vendor; compact?: boolean }) {
  const v = VENDOR[vendor];
  return (
    <span className={`vendor-mark vendor-${vendor}${compact ? ' compact' : ''}`} data-testid={`vendor-${vendor}`} title={v.name} aria-label={v.name}>
      <i aria-hidden>{v.glyph}</i>{!compact && <span>{v.name}</span>}
    </span>
  );
}

const R = 24, C = 2 * Math.PI * R;
function Ring({ name, w, now }: { name: string; w: UsageWindow | null; now: number }) {
  const rem = w ? remaining(w)! : null;
  return (
    <div className="gauge" data-testid={`ring-${name}`}>
      <svg className={`ring lvl-${level(rem)}`} width={60} height={60} viewBox="0 0 60 60" role="img" aria-label={t('account.ringLeft', { name, left: rem === null ? '—' : fmtPct(rem) })}>
        <circle className="ring-bg" cx={30} cy={30} r={R} fill="none" strokeWidth={5} />
        {rem !== null && <circle className="ring-fg" cx={30} cy={30} r={R} fill="none" strokeWidth={5} strokeLinecap="round"
          strokeDasharray={`${C * rem} ${C}`} transform="rotate(-90 30 30)" />}
        <text x={30} y={34} textAnchor="middle" className="ring-pct">{rem === null ? '—' : fmtPct(rem)}</text>
      </svg>
      <span className="ring-name">{name}</span>
      {/* Always two lines (clock, then countdown) so both rings line up. */}
      <em className="ring-reset">
        {w
          ? <><span>reset {fmtReset(w.resetsAt, now)}</span><span>{fmtLeft(w.resetsAt, now) || ' '}</span></>
          : <><span>{t('account.noDataA')}</span><span>{t('account.noDataB')}</span></>}
      </em>
    </div>
  );
}

const limitedText = (a: AccountDTO, now: number) => t('account.limitedChip', { time: fmtResetFull(a.limitedUntil!, now) });
/** Expired and not awaiting the turn that confirms a re-login (daemon: usability). */
const blocked = (a: AccountDTO) => a.authExpired && !awaitsReloginConfirm(a);

/** One account card; the active one differs only by its ACTIVE tag, accent border and ↻. */
function Acct({ a, active, now, onSwitch }: { a: AccountDTO; active: boolean; now: number; onSwitch: () => void }) {
  const limited = isLimited(a, now);
  return (
    <div className={`acct vendor-${a.vendor}${active ? ' active' : ''}${limited ? ' limited' : ''}${a.authExpired ? ' expired' : ''}`}
      data-testid={active ? (a.vendor === 'claude' ? 'account-card' : `${a.vendor}-account-card`) : 'acct-other'} data-expired={a.authExpired || undefined}>
      <VendorMark vendor={a.vendor} />
      <div className="ah">
        <AccountName a={a} />
        {limited && <span className="acct-tag bad">LIMITED</span>}
        {active
          ? <>
              <span className="acct-tag">ACTIVE</span>
              {a.vendor !== 'opencode' && <button type="button" className="icon-btn sm" aria-label={t('account.refreshUsage')} title={t('account.refreshUsage')}
                onClick={() => Api.refreshUsage(a.id).catch(() => {})}>↻</button>}
            </>
          : blocked(a)
            ? <span className="acct-tag bad">{t('account.expiredTag')}</span>
            : <button type="button" className="btn xs" title={t('account.switchTo', { label: a.label })} onClick={onSwitch}>Switch</button>}
      </div>
      {a.authExpired && <div className="acct-msg">{t('account.loginExpired2')}{a.loginPending
        ? <> · <span data-testid="account-card-pending">{t('account.pending')}</span></>
        : <> · <button type="button" className="account-relogin acct-relogin" onClick={() => Api.loginAccount(a.id).catch(() => {})}>{t('account.relogin')}</button></>}</div>}
      {a.loginError && !a.loginPending && <div className="acct-msg" data-testid="account-card-login-error" title={a.loginError}>⚠ {a.loginError}</div>}
      {limited
        ? <div className="lim">{limitedText(a, now)}</div>
        : a.vendor === 'opencode'
          ? <div className="acct-msg">{t('account.opencodeManaged')}</div>
          : <div className="arings"><Ring name="5h" w={a.fiveHour} now={now} /><Ring name="Week" w={a.week} now={now} /></div>}
    </div>
  );
}

/** Active account first, then the other logged-in (or expired) Claude ones by priority, then Codex, then OpenCode. */
function ordered(accounts: Record<string, AccountDTO>, settings: AppSettingsDTO | null): { claude: AccountDTO[]; codex: AccountDTO[]; opencode: AccountDTO[] } {
  const active = settings ? accounts[settings.activeAccountId] : undefined;
  const shown = Object.values(accounts)
    .filter((a) => a.id !== active?.id && (a.loggedIn || a.authExpired))
    .sort((a, b) => a.sortOrder - b.sortOrder);
  // The active Codex account leads its group (it may be logged out, in which case it is simply absent).
  const codex = shown.filter((a) => a.vendor === 'codex');
  const activeCodex = settings?.activeCodexAccountId ? codex.find((a) => a.id === settings.activeCodexAccountId) : undefined;
  const opencode = shown.filter((a) => a.vendor === 'opencode');
  return {
    claude: active ? [active, ...shown.filter((a) => a.vendor === 'claude')] : shown.filter((a) => a.vendor === 'claude'),
    codex: activeCodex ? [activeCodex, ...codex.filter((a) => a !== activeCodex)] : codex,
    opencode,
  };
}

const r = 12, c = 2 * Math.PI * r;
/** Compact dock: one small 5h ring per account; the full cards open on hover (RightColumn).
 *  `currentId` (the open session's account) gets a name box above the rings, its caret on that account's ring;
 *  `current` (RightColumn: the session's account switcher) fills that box instead of the plain name. */
export function AccountDock({ accounts, settings, now: nowProp, currentId, current }: Props & { currentId?: string | null; current?: ReactNode }) {
  const now = nowProp ?? Date.now();
  const { claude, codex, opencode } = ordered(accounts, settings);
  const all = [...claude, ...codex, ...opencode];
  const cur = currentId ? accounts[currentId] : undefined;
  const items = useRef(new Map<string, HTMLSpanElement>());
  const [caretX, setCaretX] = useState<number | null>(null);
  const order = all.map((a) => a.id).join(',');
  useLayoutEffect(() => {
    const el = cur ? items.current.get(cur.id) : undefined;
    setCaretX(el ? el.offsetLeft + el.offsetWidth / 2 : null);
  }, [cur?.id, order]);
  if (!all.length) return null;
  return (
    <div className="adock-wrap">
      {cur && (
        <div className={`adock-cur${current ? ' has-chip' : ''}`} data-testid="dock-current" title={current ? undefined : t('account.sessionUses', { vendor: VENDOR[cur.vendor].name, label: cur.label })}>
          {current ?? <><VendorMark vendor={cur.vendor} compact /><span className="account-name">{cur.label}</span></>}
          {caretX !== null && <i className="adock-caret" data-testid="dock-caret" aria-hidden style={{ left: caretX }} />}
        </div>
      )}
    <div className="adock" data-testid="account-dock">
      {all.map((a, i) => {
        const limited = isLimited(a, now);
        const rem = limited ? 0 : a.fiveHour ? remaining(a.fiveHour)! : null;
        const pct = rem === null ? '—' : fmtPct(rem);
        return (
          <span key={a.id} className={`adock-item vendor-${a.vendor}${i === claude.length && codex.length ? ' first-codex' : i === claude.length + codex.length && opencode.length ? ' first-opencode' : ''}`}
            data-current={a.id === cur?.id || undefined}
            ref={(el) => { if (el) items.current.set(a.id, el); else items.current.delete(a.id); }}>
          <svg className={`ring mini lvl-${level(rem)}${i === 0 ? ' active' : ''}${a.authExpired ? ' expired' : ''}`}
            width={32} height={32} viewBox="0 0 32 32" role="img" aria-label={t('account.fiveHLeft', { label: a.label, pct })}>
            <title>{t('account.fiveHTitle', { name: VENDOR[a.vendor].name, label: a.label, active: i === 0 ? ' (active)' : '', pct })}</title>
            <circle className="ring-bg" cx={16} cy={16} r={r} fill="none" strokeWidth={3} />
            {rem !== null && <circle className="ring-fg" cx={16} cy={16} r={r} fill="none" strokeWidth={3} strokeLinecap="round"
              strokeDasharray={`${c * rem} ${c}`} transform="rotate(-90 16 16)" />}
            <text x={16} y={19} textAnchor="middle" className="ring-pct">{rem === null ? '—' : Math.round(rem * 100)}</text>
          </svg>
          <VendorMark vendor={a.vendor} compact />
          </span>
        );
      })}
    </div>
    </div>
  );
}

/** Right-column account list: the active account first, then the other logged-in ones by priority. */
export function AccountCard({ accounts, settings, now: nowProp }: Props) {
  // Re-render every 30s so the reset countdown moves on its own; an explicit `now` (tests) pins the clock.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (nowProp !== undefined) return;
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, [nowProp]);
  const now = nowProp ?? Date.now();

  const { claude: [active, ...others], codex, opencode } = ordered(accounts, settings);
  if (!active && !codex.length && !opencode.length) return null;
  const choose = (a: AccountDTO) => {
    if (!blocked(a)) Api.patchAppSettings({ activeAccountId: a.id }).catch(() => {});
  };
  const chooseCodex = (a: AccountDTO) => {
    if (!blocked(a)) Api.patchAppSettings({ activeCodexAccountId: a.id }).catch(() => {});
  };

  return (
    <div className="accounts">
      {active && <Acct a={active} active now={now} onSwitch={() => {}} />}
      {others.map((a) => <Acct key={a.id} a={a} active={false} now={now} onSwitch={() => choose(a)} />)}
      {codex.length > 0 && <div className="acct-group" data-testid="codex-group">Codex</div>}
      {codex.map((a) => <Acct key={a.id} a={a} active={a.id === settings?.activeCodexAccountId} now={now} onSwitch={() => chooseCodex(a)} />)}
      {opencode.length > 0 && <div className="acct-group acct-group-opencode" data-testid="opencode-group">OpenCode</div>}
      {opencode.map((a) => <Acct key={a.id} a={a} active now={now} onSwitch={() => {}} />)}
    </div>
  );
}
