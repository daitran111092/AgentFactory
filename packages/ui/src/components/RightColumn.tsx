import { t } from '@af/shared';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import type { AccountDTO, AppSettingsDTO, PinnedMessageDTO, SessionLineDTO, Vendor } from '@af/shared';
import { Api } from '../api.ts';
import { useStore } from '../state/store.ts';
import { requestPinJump } from '../state/pinJump.ts';
import { AccountCard, AccountDock, VendorMark } from './AccountCard.tsx';
import { AccountChip } from './AccountChip.tsx';
import { PinnedPanel } from './PinnedPanel.tsx';
import { TaskList, tasksLabel } from './TaskList.tsx';
import { ChevronIcon, PinIcon } from './icons.tsx';

type Tab = 'tasks' | 'pins';
const TAB_LS_KEY = 'af.rightTab';
const loadTab = (): Tab => { try { return localStorage.getItem(TAB_LS_KEY) === 'pins' ? 'pins' : 'tasks'; } catch { return 'tasks'; } };
const NO_PINS: PinnedMessageDTO[] = [];
const NO_CLOSED: string[] = [];

interface Props {
  accounts: Record<string, AccountDTO>;
  settings: AppSettingsDTO | null;
  lines: Record<string, SessionLineDTO>;
  sessionId: string | null;
  onManage: () => void;
  /** Drag handle on the left edge (owned by App, which owns the column width). */
  resizer?: ReactNode;
  /** Shown as a 36px rail (expand, Tasks, Pinned) instead of the full column. */
  collapsed?: boolean;
  onCollapse?: (collapsed: boolean) => void;
}

/** Chat-mode right column: the open session's Tasks / Pinned tabs on top, a compact accounts dock
 *  (one 5h ring per account) at the bottom; hovering or focusing the dock opens the full panel. */
export function RightColumn({ accounts, settings, lines, sessionId, onManage, resizer, collapsed = false, onCollapse }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [chipOpen, setChipOpen] = useState(false);
  /** Pointer inside the accounts corner: losing focus (e.g. a rename input unmounting) must not close the panel then. */
  const hover = useRef(false);
  const [tab, setTabState] = useState<Tab>(loadTab);
  const setTab = (t: Tab) => { setTabState(t); try { localStorage.setItem(TAB_LS_KEY, t); } catch { /* ignore */ } };
  const pins = useStore((s) => (sessionId && s.pins[sessionId]) || NO_PINS);
  const closedIds = useStore((s) => (sessionId && s.closedTasks[sessionId]) || NO_CLOSED);
  const setClosed = (unitIds: string[], closed: boolean) => { if (sessionId) void Api.setTasksClosed(sessionId, unitIds, closed).catch(() => {}); };
  const items = useStore((s) => (sessionId ? s.items[sessionId] : undefined));
  const visibleSeqs = useMemo(() => new Set((items ?? []).map((it) => it.seq)), [items]);
  const line = sessionId ? lines[sessionId] : undefined;
  /** The open session's account (its own, else the app's active one for its vendor), boxed over the dock. */
  const session = useStore((s) => (sessionId ? s.sessions[sessionId] : undefined));
  const currentId = session ? session.accountId ?? (session.vendor === 'claude' ? settings?.activeAccountId
    : session.vendor === 'codex' ? settings?.activeCodexAccountId
      : Object.values(accounts).find((a) => a.vendor === 'opencode')?.id) ?? null : null;
  /** Same as the dialog's "+ Claude / + Codex": create, then open the browser login; the card appears once logged in.
   *  OpenCode has one global account instead (managed by its own CLI), so it has no "+" button. */
  const add = (vendor: Vendor) => {
    setError(null); setPicking(false);
    Api.createAccount(vendor).then((a) => Api.loginAccount(a.id)).catch((e: Error) => setError(e.message));
  };
  if (collapsed) {
    const tasks = tasksLabel(line);
    const count = tasks.replace(/^Tasks\s*/, '');
    const show = (to: Tab) => { setTab(to); onCollapse?.(false); };
    return (
      <aside className="right-rail" data-testid="right-rail" aria-label={t('hud.tasksAccounts')}>
        <button type="button" className="ghost-icon" data-testid="rc-expand" aria-label={t('rc.expand')} data-tip={t('rc.expand')}
          aria-expanded={false} onClick={() => onCollapse?.(false)}><ChevronIcon dir="left" /></button>
        <button type="button" className="ghost-icon rail-count" data-testid="rc-rail-tasks" aria-label={tasks} data-tip={tasks} onClick={() => show('tasks')}>
          <span aria-hidden>☑</span>{count && <small>{count}</small>}
        </button>
        <button type="button" className="ghost-icon rail-count" data-testid="rc-rail-pins" aria-label={`Pinned ${pins.length}`} data-tip={`Pinned ${pins.length}`} onClick={() => show('pins')}>
          <PinIcon />{pins.length > 0 && <small>{pins.length}</small>}
        </button>
      </aside>
    );
  }
  return (
    <aside className="right-col" data-testid="right-col" aria-label={t('hud.tasksAccounts')}>
      {resizer}
      <div className="rc-title rc-tabs" role="tablist" aria-label="Tasks / Pinned">
        <button type="button" role="tab" className="rc-tab" data-testid="rc-tab-tasks" aria-selected={tab === 'tasks'} onClick={() => setTab('tasks')}>{tasksLabel(line)}</button>
        <button type="button" role="tab" className="rc-tab" data-testid="rc-tab-pins" aria-selected={tab === 'pins'} onClick={() => setTab('pins')}>Pinned{pins.length > 0 ? ` ${pins.length}` : ''}</button>
        {onCollapse && (
          <button type="button" className="ghost-icon rc-collapse" data-testid="rc-collapse" aria-label={t('rc.collapse')} data-tip={t('rc.collapse')}
            aria-expanded onClick={() => onCollapse(true)}><ChevronIcon dir="right" /></button>
        )}
      </div>
      <div className="rc-body" role="tabpanel">
        {tab === 'tasks' ? <TaskList key={sessionId ?? ''} line={line} closedIds={closedIds}
            onClose={(ids) => setClosed(ids, true)} onReopen={(id) => setClosed([id], false)} />
          : sessionId ? <PinnedPanel pins={pins} visibleSeqs={visibleSeqs} onJump={(seq) => requestPinJump(sessionId, seq)}
            onUnpin={(seq) => { void Api.unpinMessage(sessionId, seq).catch(() => {}); }} />
          : <p className="rc-empty">{t('hud.noSession')}</p>}
      </div>
      <section className="rc-accounts" onMouseEnter={() => { hover.current = true; setOpen(true); }}
        onMouseLeave={(e) => {
          hover.current = false;
          // Still typing a new account name: keep the panel until that input loses focus.
          if (e.currentTarget.contains(document.activeElement) && document.activeElement?.tagName === 'INPUT') return;
          setOpen(false); setPicking(false);
        }}
        onFocus={() => setOpen(true)}
        onBlur={(e) => { if (!hover.current && !e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false); }}>
        {open && !chipOpen && (
          <div className="rc-pop" data-testid="accounts-pop">
            <h3 className="rc-title">
              <span>Accounts</span>
              <span className="rc-actions">
                <button type="button" className="icon-btn sm" aria-label={t('account.add')} title={t('account.add')} aria-expanded={picking}
                  onClick={() => setPicking((v) => !v)}>+</button>
                <button type="button" className="icon-btn sm" aria-label={t('account.manage')} title={t('account.manage')} onClick={onManage}>⚙</button>
              </span>
            </h3>
            {picking && (
              <div className="rc-add" role="menu" aria-label={t('account.add')}>
                {(['claude', 'codex'] as const).map((v) => (
                  <button key={v} type="button" role="menuitem" className="btn xs" onClick={() => add(v)}><VendorMark vendor={v} /></button>
                ))}
              </div>
            )}
            {settings && (
              <label className="rc-toggle">
                <input type="checkbox" checked={settings.autoSwitch}
                  onChange={(e) => Api.patchAppSettings({ autoSwitch: e.target.checked }).catch(() => {})} />
                <span>{t('account.autoSwitch')}</span>
              </label>
            )}
            {error && <p className="error rc-error" role="alert">{error}</p>}
            <AccountCard accounts={accounts} settings={settings} />
          </div>
        )}
        {/* tabIndex: keyboard users open the panel by focusing the dock. */}
        <div tabIndex={0} aria-label="Accounts" aria-expanded={open} className="rc-dock-btn">
          <AccountDock accounts={accounts} settings={settings} currentId={currentId}
            current={session && <AccountChip session={session} dock onOpenChange={setChipOpen} />} />
          {error && !open && <span className="rc-dock-err" title={error}>⚠</span>}
        </div>
      </section>
    </aside>
  );
}
