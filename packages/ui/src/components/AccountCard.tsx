import { useEffect, useRef, useState } from 'react';
import type { AccountDTO, AppSettingsDTO, UsageWindow } from '@af/shared';
import { Api } from '../api.ts';
import { BatteryIcon } from './BatteryIcon.tsx';
import { fmtCountdown, fmtPct, fmtReset, glowLevel, isLimited, remaining } from './usageLevel.ts';

interface Props { accounts: Record<string, AccountDTO>; settings: AppSettingsDTO | null; onManage: () => void; now?: number }

function WindowRow({ name, w, now }: { name: string; w: UsageWindow | null; now: number }) {
  if (!w) return null;
  const left = fmtCountdown(w.resetsAt, now);
  return <div className="account-row"><span className="k">{name}</span><span className="v"><span>Remain {fmtPct(remaining(w)!)}</span>{' '}<span>· reset {fmtReset(w.resetsAt, now)}</span>{left && <>{' '}<span>{left}</span></>}</span></div>;
}

/** Sidebar footer (spec accounts §5.1): active account, 5h/week usage, switcher. Border + glow follow the 5h level. */
export function AccountCard({ accounts, settings, onManage, now: nowProp }: Props) {
  // Re-render every 30s so the reset countdown moves on its own; an explicit `now` (tests) pins the clock.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (nowProp !== undefined) return;
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, [nowProp]);
  const now = nowProp ?? Date.now();
  const [open, setOpen] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const active = settings ? accounts[settings.activeAccountId] : undefined;
  const loggedIn = Object.values(accounts).filter((a) => a.loggedIn).sort((a, b) => a.sortOrder - b.sortOrder);

  // WAI-ARIA listbox roving focus: opening the menu focuses the active option. This intentionally
  // depends only on `open` (not `active`/`loggedIn`) — it should fire once per open, not whenever
  // props change while the menu happens to be open.
  useEffect(() => {
    if (!open || !active) return;
    const idx = Math.max(0, loggedIn.findIndex((a) => a.id === active.id));
    setFocusedIndex(idx);
    optionRefs.current[idx]?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!settings || !active) return null;
  const glow = glowLevel(active, now);

  /** Closes the menu. `refocusToggle` is false only for the outside-click path, where focus
   *  should stay wherever the user clicked rather than jump back to the switcher button. */
  const closeMenu = (refocusToggle: boolean) => {
    setOpen(false);
    if (refocusToggle) toggleRef.current?.focus();
  };
  const choose = (id: string) => {
    closeMenu(true);
    if (id !== active.id) Api.patchAppSettings({ activeAccountId: id }).catch(() => {});
  };

  // Arrow keys clamp at the first/last option (no wrap-around); Home/End jump to the ends;
  // Enter/Space activate the focused option; Escape closes and returns focus to the toggle.
  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const last = loggedIn.length - 1;
    switch (e.key) {
      case 'Escape':
        e.preventDefault();
        closeMenu(true);
        break;
      case 'ArrowDown': {
        e.preventDefault();
        const i = Math.min(focusedIndex + 1, last);
        setFocusedIndex(i);
        optionRefs.current[i]?.focus();
        break;
      }
      case 'ArrowUp': {
        e.preventDefault();
        const i = Math.max(focusedIndex - 1, 0);
        setFocusedIndex(i);
        optionRefs.current[i]?.focus();
        break;
      }
      case 'Home': {
        e.preventDefault();
        setFocusedIndex(0);
        optionRefs.current[0]?.focus();
        break;
      }
      case 'End': {
        e.preventDefault();
        setFocusedIndex(last);
        optionRefs.current[last]?.focus();
        break;
      }
      case 'Enter':
      case ' ': {
        e.preventDefault();
        const a = loggedIn[focusedIndex];
        if (a) choose(a.id);
        break;
      }
      default:
        break;
    }
  };

  return (
    <div ref={ref} className={`account-card glow-${glow}`} data-testid="account-card">
      <div className="account-head">
        <button ref={toggleRef} type="button" className="account-switch" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <BatteryIcon account={active} now={now} />
          <span className="account-name" title={active.label}>{active.label}</span>
          <span className="caret" aria-hidden>▾</span>
        </button>
        <button type="button" className="icon-btn" aria-label="Cập nhật usage" title="Cập nhật usage"
          onClick={() => Api.refreshUsage(active.id).catch(() => {})}>↻</button>
      </div>
      <div className="account-usage">
        {isLimited(active, now) && <div className="account-row limited">Hết limit · reset {fmtReset(active.limitedUntil!, now)}</div>}
        {!active.fiveHour && !active.week
          ? <div className="account-row muted">Chưa có dữ liệu usage</div>
          : <><WindowRow name="5h" w={active.fiveHour} now={now} /><WindowRow name="Tuần" w={active.week} now={now} /></>}
      </div>
      {open && (
        <div className="account-menu" role="listbox" aria-label="Chọn account" tabIndex={-1} onKeyDown={onMenuKeyDown}>
          {loggedIn.map((a, i) => (
            <div key={a.id} ref={(el) => { optionRefs.current[i] = el; }} role="option" aria-selected={a.id === active.id}
              tabIndex={i === focusedIndex ? 0 : -1}
              className={`account-option ${isLimited(a, now) ? 'dim' : ''}`}
              onClick={() => choose(a.id)}>
              <BatteryIcon account={a} size="sm" now={now} />
              <span className="account-name" title={a.label}>{a.label}</span>
              {a.plan && <small className="muted">{a.plan}</small>}
              {a.id === active.id && <span className="check" aria-hidden>✓</span>}
            </div>
          ))}
          <label className="account-auto">
            <input type="checkbox" checked={settings.autoSwitch}
              onChange={(e) => Api.patchAppSettings({ autoSwitch: e.target.checked }).catch(() => {})} />
            Tự chuyển account khi hết limit
          </label>
          <button type="button" className="account-manage" onClick={() => { closeMenu(true); onManage(); }}>Quản lý account…</button>
        </div>
      )}
    </div>
  );
}
