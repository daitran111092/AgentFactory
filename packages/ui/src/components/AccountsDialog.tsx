import { t, VENDOR_LABELS } from '@af/shared';
import { useState } from 'react';
import type { AccountDTO, Vendor } from '@af/shared';
import { Api } from '../api.ts';
import { BatteryIcon } from './BatteryIcon.tsx';
import { VendorMark } from './AccountCard.tsx';

interface Props { open: boolean; onClose: () => void; accounts: Record<string, AccountDTO>; activeAccountId: string | null }

const status = (a: AccountDTO) => (a.loginPending ? t('account.statusPending') : a.authExpired ? t('account.statusExpired') : a.loggedIn ? t('account.statusLoggedIn') : t('account.statusLoggedOut'));

/** "Quản lý account" (spec accounts §5.4). Rows update live through account.updated events. */
export function AccountsDialog({ open, onClose, accounts, activeAccountId }: Props) {
  const [confirming, setConfirming] = useState<string | null>(null);
  /** Logging out a default account also logs out the user's terminal `claude` / `codex`: two-step confirm (holds its id). */
  const [confirmingLogout, setConfirmingLogout] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!open) return null;
  // Claude first, then Codex, then OpenCode; ↑/↓ only reorder inside a vendor (the daemon swaps same-vendor neighbours).
  const rank = (a: AccountDTO) => (a.vendor === 'opencode' ? 2 : a.vendor === 'codex' ? 1 : 0);
  const opencode = Object.values(accounts).find((a) => a.vendor === 'opencode');
  const list = Object.values(accounts).sort((a, b) => rank(a) - rank(b) || a.sortOrder - b.sortOrder);
  const sameVendor = (i: number, j: number) => list[j] !== undefined && list[j].vendor === list[i].vendor;
  const run = (p: Promise<unknown>) => { setError(null); p.catch((e: Error) => setError(e.message)); };

  const add = (vendor: Vendor) => run(Api.createAccount(vendor).then((a) => Api.loginAccount(a.id)));

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog accounts-dialog" role="dialog" aria-modal="true" aria-label={t('account.manage')}
        onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }} tabIndex={-1}>
        <h2>{t('account.manage')}</h2>
        <p className="hint">{t('account.manageHint')}</p>
        <ul className="account-list">
          {list.map((a, i) => {
            const removable = !a.isDefault && a.id !== activeAccountId;
            const cli = VENDOR_LABELS[a.vendor];
            return (
              <li key={a.id} className="account-item">
                <BatteryIcon account={a} size="sm" />
                <VendorMark vendor={a.vendor} compact />
                <div className="account-meta">
                  <span className="account-name">{a.label}</span>
                  <small className="muted">
                    {a.plan && <span>{a.plan} · </span>}
                    <span className={`status${a.authExpired && !a.loginPending ? ' expired' : ''}`}>{status(a)}</span>
                    {a.loginPending && <span className="spinner" aria-hidden />}
                  </small>
                  {a.id === activeAccountId && <small className="badge">{t('account.inUse')}</small>}
                  {a.loginError && <small className="error">{a.loginError}</small>}
                </div>
                <div className="account-actions">
                  <button type="button" className="icon-btn" aria-label={t('account.up')} disabled={!sameVendor(i, i - 1)} onClick={() => run(Api.patchAccount(a.id, { move: 'up' }))}>↑</button>
                  <button type="button" className="icon-btn" aria-label={t('account.down')} disabled={!sameVendor(i, i + 1)} onClick={() => run(Api.patchAccount(a.id, { move: 'down' }))}>↓</button>
                  {!a.loggedIn && !a.loginPending && <button type="button" className="btn" onClick={() => run(Api.loginAccount(a.id))}>{t('account.login')}</button>}
                  {a.loggedIn && !a.loginPending && <button type="button" className={a.authExpired ? 'btn primary' : 'btn link'} onClick={() => run(Api.loginAccount(a.id))}>{t('account.relogin')}</button>}
                  {a.loggedIn && a.vendor !== 'opencode' && (a.isDefault && confirmingLogout === a.id
                    ? <button type="button" className="btn danger" onClick={() => { setConfirmingLogout(null); run(Api.logoutAccount(a.id)); }}>{t('account.logoutConfirm', { cli })}</button>
                    : <button type="button" className="btn" onClick={() => (a.isDefault ? setConfirmingLogout(a.id) : run(Api.logoutAccount(a.id)))}>{t('account.logout')}</button>)}
                  {removable && (confirming === a.id
                    ? <button type="button" className="btn danger" onClick={() => { setConfirming(null); run(Api.deleteAccount(a.id)); }}>{t('account.deleteConfirm')}</button>
                    : <button type="button" className="btn" onClick={() => setConfirming(a.id)}>{t('account.delete')}</button>)}
                </div>
              </li>
            );
          })}
        </ul>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={() => add('claude')}>+ Claude</button>
          <button type="button" className="btn" onClick={() => add('codex')}>+ Codex</button>
          {opencode && !opencode.loggedIn && !opencode.loginPending && <button type="button" className="btn" onClick={() => run(Api.loginAccount(opencode.id))}>+ {VENDOR_LABELS.opencode}</button>}
          <button type="button" className="btn primary" onClick={onClose}>{t('common.done')}</button>
        </div>
      </div>
    </div>
  );
}
