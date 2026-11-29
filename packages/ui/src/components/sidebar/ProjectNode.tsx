import { useState, type DragEvent } from 'react';
import type { AccountDTO } from '@af/shared';
import type { GroupItem, ProjectItem } from '../../sidebar/tree.ts';
import type { NodeCtx } from './ctx.ts';
import { Chevron } from './Chevron.tsx';
import { Flag } from '../Flag.tsx';
import { SESSION_DRAG } from '../SessionRow.tsx';
import { PopMenu, SubMenu } from './SessionMenu.tsx';
import { VendorMark } from '../AccountCard.tsx';

/** Drop target for a dragged session row: highlights while hovered, calls `onDrop(sessionId)`. */
function useDrop(onDrop: (sessionId: string) => void) {
  const [over, setOver] = useState(false);
  const accepts = (e: DragEvent) => e.dataTransfer.types.includes(SESSION_DRAG);
  return {
    over,
    props: {
      onDragOver: (e: DragEvent) => { if (accepts(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOver(true); } },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => {
        setOver(false);
        const id = e.dataTransfer.getData(SESSION_DRAG);
        if (id) { e.preventDefault(); onDrop(id); }
      },
    },
  };
}

function GroupNode({ g, projectId, ctx }: { g: GroupItem; projectId: string; ctx: NodeCtx }) {
  const hot = g.attention || g.running;
  const open = ctx.isOpen(g.key, hot);
  const drop = useDrop((sid) => ctx.onDropSession(sid, projectId, g.group.id));
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const run = (fn: () => void) => () => { setMenu(null); fn(); };
  return (
    <div className="side-group" data-testid="sidebar-group">
      <button
        type="button"
        className={`side-group-head${drop.over ? ' drop' : ''}`}
        aria-expanded={open}
        onClick={() => ctx.toggle(g.key, hot)}
        onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}
        {...drop.props}
      >
        <Chevron open={open} size={12} />
        <span className="name">{g.group.name}</span>
        <span className="side-count">{g.sessions.length}</span>
        {g.running && <i className="dot running" aria-label="Có session đang chạy" />}
      </button>
      {menu && (
        <PopMenu x={menu.x} y={menu.y} rows={2} testId="group-menu" onClose={() => setMenu(null)}>
          <button type="button" role="menuitem" onClick={run(() => ctx.onRenameGroup(g.group))}>Đổi tên…</button>
          <button type="button" role="menuitem" className="danger" onClick={run(() => ctx.onDeleteGroup(g.group))}>Xoá group</button>
        </PopMenu>
      )}
      {open && <div className="side-group-body">{g.sessions.map((s) => ctx.renderSession(s))}</div>}
    </div>
  );
}

/** One project: header (name, branch, ❓ / 👋), its groups, ungrouped sessions, Archived, "+ Session" / "+ Group". */
/** Account picker rows grouped by vendor. Both vendors can be a project default. */
export function AccountRows({ accounts, current, onPick }: { accounts: AccountDTO[]; current: string | null; onPick(id: string): void }) {
  const groups = [['claude', 'Claude'], ['codex', 'Codex']] as const;
  return (
    <>
      {groups.map(([vendor, name]) => {
        const list = accounts.filter((a) => a.vendor === vendor);
        if (!list.length) return null;
        return [
          <div key={`h-${vendor}`} className="side-menu-label">{name}</div>,
          ...list.map((a) => {
            const on = a.id === current;
            return (
              <button key={a.id} type="button" role="menuitemradio" aria-checked={on} data-testid="menu-account" className={`acct-row${on ? ' on' : ''}`}
                disabled={on} title={a.label} onClick={() => onPick(a.id)}>
                <VendorMark vendor={a.vendor} compact /><span className="acct-row-name">{on ? '✓ ' : ''}{a.label}</span>
              </button>
            );
          }),
        ];
      })}
    </>
  );
}

export function ProjectNode({ item, ctx, active = true }: { item: ProjectItem; ctx: NodeCtx; active?: boolean }) {
  const { project: p, sessions } = item;
  const hot = item.attention || item.running;
  const open = ctx.isOpen(item.key, hot);
  const archivedKey = `archived:${p.id}`;
  const archivedOpen = ctx.isOpen(archivedKey);
  const groupName = new Map(sessions.groups.map((g) => [g.group.id, g.group.name]));
  const drop = useDrop((sid) => ctx.onDropSession(sid, p.id, null));
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const run = (fn: () => void) => () => { setMenu(null); fn(); };
  const acc = p.accountId ? ctx.accounts.find((a) => a.id === p.accountId) : undefined;
  const accLine = `Account: ${acc ? acc.label : p.accountId ? '(đã xoá) → mặc định chung' : 'mặc định chung'}`;
  return (
    <div className="project-node top-node project" data-testid="sidebar-project">
      <button
        type="button"
        className={`project-header sz-panel${item.running ? ' orbit' : ''}${drop.over ? ' drop' : ''}`}
        title={`${p.root}\n${accLine}`}
        aria-expanded={open}
        onClick={() => ctx.toggle(item.key, hot)}
        onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}
        {...drop.props}
      >
        <Chevron open={open} />
        <span className="name">{item.label}</span>
        {p.branch && <span className="branch sz-chip" data-testid="project-branch" title={`Nhánh Git: ${p.branch}`}>⎇ {p.branch}</span>}
        {item.asking
          ? <Flag kind="ask" testId="project-attention" label="Có session đang hỏi bạn" clearLabel="Clear all" onClear={() => ctx.onDismiss(item.flagged)} />
          : item.awaiting && <Flag kind="wave" testId="project-wave" label="Có session chờ bạn trả lời" clearLabel="Clear all" onClear={() => ctx.onDismiss(item.flagged)} />}
      </button>
      {menu && (
        <PopMenu x={menu.x} y={menu.y} rows={7} testId="project-menu" onClose={() => setMenu(null)}>
          <div className="side-menu-label">Account mặc định</div>
          <button type="button" role="menuitemradio" aria-checked={!acc} data-testid="menu-account-follow" className={!acc ? 'on' : ''}
            disabled={!acc} onClick={run(() => ctx.onSetAccount(p.id, null))}>{!acc ? '✓ ' : ''}Theo account mặc định</button>
          <SubMenu label={acc ? <>Đổi account · {acc.label}</> : 'Đổi account'} rows={ctx.accounts.length + 2} testId="menu-accounts">
            <AccountRows accounts={ctx.accounts} current={acc?.id ?? null} onPick={(id) => { setMenu(null); ctx.onSetAccount(p.id, id); }} />
          </SubMenu>
          <hr />
          {active
            ? <button type="button" role="menuitem" data-testid="menu-inactive" disabled={item.running}
                title={item.running ? 'Dừng hết session đang chạy trước' : undefined}
                onClick={run(() => ctx.onSetInactive(p.id, true))}>Chuyển sang Không hoạt động</button>
            : p.inactiveAt && <button type="button" role="menuitem" data-testid="menu-active" onClick={run(() => ctx.onSetInactive(p.id, false))}>Chuyển về Hoạt động</button>}
          <button type="button" role="menuitem" className="danger" onClick={run(() => { if (confirm(`Ẩn project ${p.name}?`)) ctx.onHide(p.id); })}>Ẩn project</button>
        </PopMenu>
      )}
      {open && (
        <div className="project-body">
          {sessions.groups.map((g) => <GroupNode key={g.key} g={g} projectId={p.id} ctx={ctx} />)}
          {sessions.direct.map((s) => ctx.renderSession(s))}
          {sessions.archived.length > 0 && (
            <button type="button" className="side-older" data-testid="archived-toggle" aria-expanded={archivedOpen} onClick={() => ctx.toggle(archivedKey)}>
              <Chevron open={archivedOpen} size={12} /> Archived ({sessions.archived.length})
            </button>
          )}
          {archivedOpen && sessions.archived.map((s) => ctx.renderSession(s, s.groupId ? groupName.get(s.groupId) : undefined))}
          <div className="add-row">
            <button type="button" className="add-session" onClick={() => ctx.onNewSession(p.id)}>+ Session</button>
            <button type="button" className="add-session" data-testid="add-group" onClick={() => ctx.onNewGroup(p.id)}>+ Group</button>
          </div>
        </div>
      )}
    </div>
  );
}
