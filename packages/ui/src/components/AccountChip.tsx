import { useEffect, useRef, useState } from 'react';
import { awaitsReloginConfirm, type AccountDTO, type AgentMap, type SessionDTO, t, VENDORS, VENDOR_LABELS } from '@af/shared';
import { Api } from '../api.ts';
import { useStore } from '../state/store.ts';
import { BatteryIcon } from './BatteryIcon.tsx';
import { VendorMark } from './AccountCard.tsx';
import { fmtReset, isLimited } from './usageLevel.ts';

const busyTitle = () => t('session.busyAccount');
/** Same as the daemon's HANDBACK_GRACE_MS (sessions/idle.ts): a subagent that just handed back may wake main up. */
const HANDBACK_GRACE_MS = 120_000;

/** Background subagent work of a session — the daemon's isBusy rule (non-main agent running or updated < 120 s). */
export const hasBackgroundWork = (agents: AgentMap, sessionId: string, now: number) => Object.values(agents).some((a) =>
  a.sessionId === sessionId && a.ref !== 'main' && (a.status === 'running' || now - Date.parse(a.updatedAt) < HANDBACK_GRACE_MS));

/** The session's account (spec session-controls §5), shown in the accounts dock. Choosing one pins it; the next message
 *  resumes on it. Disabled mid-turn or with background subagent work; anything else busy comes back as the daemon's 409. */
export function AccountChip({ session, now = Date.now(), dock = false, onOpenChange }: { session: SessionDTO; now?: number; dock?: boolean; onOpenChange?: (open: boolean) => void }) {
  const accounts = useStore((s) => s.accounts);
  const settings = useStore((s) => s.settings);
  const agents = useStore((s) => s.agents);
  const [open, setOpenState] = useState(false);
  const setOpen = (v: boolean | ((o: boolean) => boolean)) => setOpenState((o) => {
    const n = typeof v === 'function' ? v(o) : v;
    if (n !== o) onOpenChange?.(n);
    return n;
  });
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);
  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 4000);
    return () => clearTimeout(t);
  }, [error]);

  const unset = !session.accountId; // never launched: shows the default account, greyed
  const vendorDefault = session.vendor === 'claude' ? settings?.activeAccountId
    : session.vendor === 'codex' ? settings?.activeCodexAccountId
      : Object.values(accounts).find((a) => a.vendor === 'opencode')?.id ?? null;
  const id = session.accountId ?? vendorDefault ?? null;
  const account = id ? accounts[id] : undefined;
  if (!id) return null;
  const busy = session.state === 'running' || session.state === 'waiting' || hasBackgroundWork(agents, session.id, now);
  const shown = Object.values(accounts).filter((a) => a.loggedIn || a.authExpired).sort((a, b) => a.sortOrder - b.sortOrder);
  // A session's vendor is fixed: only same-vendor accounts can be chosen, the other vendor's are listed disabled.
  const loggedIn = shown.filter((a) => a.vendor === session.vendor);
  const other = shown.filter((a) => a.vendor !== session.vendor);
  const otherGroups = VENDORS.map((v) => ({ vendor: v, list: other.filter((a) => a.vendor === v) })).filter((g) => g.list.length > 0);
  const heading = (v: AccountDTO['vendor']) => VENDOR_LABELS[v];

  const relogin = (accountId: string) => {
    setOpen(false);
    setError(null);
    Api.loginAccount(accountId).catch((err: Error) => setError(err.message));
  };
  const expired = !!account?.authExpired;
  const pending = !!account?.loginPending;
  const loginError = account?.loginError ?? null;
  /** Re-login must stay reachable mid-turn (an auth failure leaves the session running): only switching is busy-gated. */
  const canOpen = !busy || loggedIn.some((a) => a.authExpired);
  const Relogin = ({ a, cls = 'account-relogin' }: { a: AccountDTO; cls?: string }) => a.loginPending
    ? <small className="muted account-pending">{t('account.pending')}</small>
    : <button type="button" className={cls} onClick={() => relogin(a.id)}>{t('account.relogin')}</button>;

  const choose = (to: string) => {
    setOpen(false);
    if (to === session.accountId && session.accountPinned) return;
    setError(null);
    Api.setSessionAccount(session.id, to).catch((err: Error) => setError(err.message));
  };

  return (
    <div ref={ref} className={`account-chip${dock ? ' dock' : ''}`} data-testid="account-chip">
      <button type="button" data-testid="account-chip-button" className={`btn account-chip-btn${unset ? ' unset' : ''}${expired ? ' expired' : ''}`} data-expired={expired || undefined}
        disabled={!canOpen} title={busy ? busyTitle() : session.accountPinned ? t('account.chipPinned') : t('account.chipDefault')}
        aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {dock && <VendorMark vendor={session.vendor} compact />}
        <span className="account-name">{expired && <span aria-hidden>⚠ </span>}{dock ? '' : '👤 '}{account?.label ?? id}</span>
        {dock ? <span className="account-chip-caret" aria-hidden>▾</span> : account && <BatteryIcon account={account} size="sm" now={now} />}
      </button>
      {pending && <small className="muted account-pending" data-testid="account-chip-pending">{t('account.pending')}</small>}
      {loginError && !pending && <span className="error account-chip-error" data-testid="account-chip-login-error" title={loginError} aria-label={loginError}>⚠</span>}
      {error && <span className="error account-chip-error" data-testid="account-chip-error" role="alert" aria-label={error} title={error}>⚠</span>}
      {open && (
        <div className="account-chip-menu" role="listbox" aria-label={t('account.forSession')}>
          {expired && account && <Relogin a={account} />}
          <div className="account-group">{heading(session.vendor)}</div>
          {loggedIn.map((a) => {
            const limited = isLimited(a, now);
            // An expired account awaiting its confirming turn is selectable (the daemon accepts it, spec §4).
            if (a.authExpired && !awaitsReloginConfirm(a)) return (
              <div key={a.id} className="account-option expired">
                <button type="button" role="option" aria-selected={a.id === session.accountId} disabled className="account-opt-main">
                  <BatteryIcon account={a} size="sm" now={now} />
                  <span className="account-name" title={a.label}>{a.label}</span>
                  <small className="error">{t('account.expiredShort')}</small>
                </button>
                {a.id !== id && <Relogin a={a} />}
              </div>
            );
            return (
              <button key={a.id} type="button" role="option" aria-selected={a.id === session.accountId} disabled={limited || busy} title={busy ? busyTitle() : undefined}
                className={`account-option${limited ? ' dim' : ''}`} onClick={() => choose(a.id)}>
                <BatteryIcon account={a} size="sm" now={now} />
                <span className="account-name" title={a.label}>{a.label}</span>
                {limited && <small className="muted">reset {fmtReset(a.limitedUntil!, now)}</small>}
                {a.id === session.accountId && <span className="check" aria-hidden>✓</span>}
              </button>
            );
          })}
          {otherGroups.map((g) => (
            <div key={g.vendor}>
              <div className="account-group">{heading(g.vendor)}</div>
              {g.list.map((a) => (
                <button key={a.id} type="button" role="option" aria-selected={false} disabled title={t('session.otherVendor', { vendor: heading(session.vendor) })}
                  className="account-option dim">
                  <VendorMark vendor={a.vendor} compact />
                  <span className="account-name">{a.label}</span>
                  <small className="muted">{t('account.otherVendor')}</small>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
