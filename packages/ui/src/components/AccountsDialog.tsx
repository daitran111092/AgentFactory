import { useState } from 'react';
import type { AccountDTO } from '@af/shared';
import { Api } from '../api.ts';
import { BatteryIcon } from './BatteryIcon.tsx';

interface Props { open: boolean; onClose: () => void; accounts: Record<string, AccountDTO>; activeAccountId: string | null }

const status = (a: AccountDTO) => (a.loginPending ? 'Đang chờ đăng nhập…' : a.loggedIn ? 'Đã đăng nhập' : 'Chưa đăng nhập');

/** "Quản lý account" (spec accounts §5.4). Rows update live through account.updated events. */
export function AccountsDialog({ open, onClose, accounts, activeAccountId }: Props) {
  const [confirming, setConfirming] = useState<string | null>(null);
  /** Logging out the default account also logs out the user's terminal `claude` (~/.claude): two-step confirm. */
  const [confirmingLogout, setConfirmingLogout] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!open) return null;
  const list = Object.values(accounts).sort((a, b) => a.sortOrder - b.sortOrder);
  const run = (p: Promise<unknown>) => { setError(null); p.catch((e: Error) => setError(e.message)); };

  const add = () => run(Api.createAccount().then((a) => Api.loginAccount(a.id)));

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog accounts-dialog" role="dialog" aria-modal="true" aria-label="Quản lý account"
        onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }} tabIndex={-1}>
        <h2>Quản lý account</h2>
        <p className="hint">Thứ tự dưới đây là thứ tự ưu tiên khi tự chuyển account. Đăng nhập mở trình duyệt; dialog tự cập nhật khi xong.</p>
        <ul className="account-list">
          {list.map((a, i) => {
            const removable = !a.isDefault && a.id !== activeAccountId;
            return (
              <li key={a.id} className="account-item">
                <BatteryIcon account={a} size="sm" />
                <div className="account-meta">
                  <span className="account-name">{a.label}</span>
                  <small className="muted">
                    {a.plan && <span>{a.plan} · </span>}
                    <span className="status">{status(a)}</span>
                    {a.loginPending && <span className="spinner" aria-hidden />}
                  </small>
                  {a.id === activeAccountId && <small className="badge">Đang dùng</small>}
                  {a.loginError && <small className="error">{a.loginError}</small>}
                </div>
                <div className="account-actions">
                  <button type="button" className="icon-btn" aria-label="Lên" disabled={i === 0} onClick={() => run(Api.patchAccount(a.id, { move: 'up' }))}>↑</button>
                  <button type="button" className="icon-btn" aria-label="Xuống" disabled={i === list.length - 1} onClick={() => run(Api.patchAccount(a.id, { move: 'down' }))}>↓</button>
                  {!a.loggedIn && !a.loginPending && <button type="button" className="btn" onClick={() => run(Api.loginAccount(a.id))}>Đăng nhập</button>}
                  {a.loggedIn && (a.isDefault && confirmingLogout
                    ? <button type="button" className="btn danger" onClick={() => { setConfirmingLogout(false); run(Api.logoutAccount(a.id)); }}>Xác nhận đăng xuất (cả Claude CLI trên máy)</button>
                    : <button type="button" className="btn" onClick={() => (a.isDefault ? setConfirmingLogout(true) : run(Api.logoutAccount(a.id)))}>Đăng xuất</button>)}
                  {removable && (confirming === a.id
                    ? <button type="button" className="btn danger" onClick={() => { setConfirming(null); run(Api.deleteAccount(a.id)); }}>Xác nhận xoá</button>
                    : <button type="button" className="btn" onClick={() => setConfirming(a.id)}>Xoá</button>)}
                </div>
              </li>
            );
          })}
        </ul>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={add}>+ Thêm account</button>
          <button type="button" className="btn primary" onClick={onClose}>Xong</button>
        </div>
      </div>
    </div>
  );
}
