import { t } from '@af/shared';
import { Fragment, useCallback, useEffect, useState, useMemo, useRef, type ReactElement, type Ref } from 'react';
import type { SessionDTO } from '@af/shared';
import type { UiState } from '../state/reduce.ts';
import { askingSessions, buildSidebarTree, projectActive } from '../sidebar/tree.ts';
import { ancestorsOf, useCollapse } from '../sidebar/useCollapse.ts';
import { SessionRow } from './SessionRow.tsx';
import { Api } from '../api.ts';
import { ProjectNode } from './sidebar/ProjectNode.tsx';
import { SessionMenu } from './sidebar/SessionMenu.tsx';
import { ThemeBadge } from '../themes/Decor.tsx';
import type { NodeCtx } from './sidebar/ctx.ts';

import { backgroundSessions } from './StatusDot.tsx';

export type SidebarAction =
  | { type: 'openSession'; id: string }
  | { type: 'openReplace'; id: string }
  | { type: 'newSession'; projectId: string }
  | { type: 'hideProject'; id: string }
  | { type: 'deleteSession'; id: string };

interface Props {
  state: UiState;
  dispatch: (action: SidebarAction) => void;
  current?: string | null;
  /** Sessions open in the active Desk's panes (the focused one is `current`). */
  onDesk?: ReadonlySet<string>;
  onAddProject?: () => void;
  onHide?: () => void;
  /** App focuses the `«` toggle after the rail's `»` unmounts. */
  toggleRef?: Ref<HTMLButtonElement>;
  /** false = hover peek overlay: the header toggle becomes `»` (pin open). */
  pinned?: boolean;
}

export function Sidebar({ state, dispatch, current = null, onDesk, onAddProject = () => {}, onHide = () => {}, toggleRef, pinned = true }: Props) {
  // Minute tick: groups ("Không hoạt động" after midnight, old suspended sessions) move with the clock even when nothing else changes.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(t); }, []);
  const tree = useMemo(() => buildSidebarTree(state, now), [state.projects, state.sessions, state.interactions, state.lines, state.agents, state.groups, now]);
  const asking = useMemo(() => askingSessions(state), [state.interactions]);
  // Sessions whose main finished its turn while background subagents keep working.
  const background = useMemo(() => backgroundSessions(state.agents), [state.agents]);
  const collapse = useCollapse();
  const navRef = useRef<HTMLElement>(null);
  // Re-run only when the selection or its path changes, not on every state tick, so a node the
  // user closes around the current session stays closed.
  const path = current ? ancestorsOf(tree, current) : null;
  const pathSig = path?.join('|') ?? '';
  useEffect(() => {
    if (!current || !path) return;
    collapse.openAll(path);
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb: () => void) => setTimeout(cb, 0);
    raf(() => {
      const q = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(current) : current;
      navRef.current?.querySelector<HTMLElement>(`[data-session-id="${q}"]`)?.scrollIntoView?.({ block: 'nearest' });
    });
  }, [current, pathSig]); // eslint-disable-line react-hooks/exhaustive-deps

  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const fail = (what: string) => (err: unknown) => { console.error(what, err); alert(`${what}: ${err instanceof Error ? err.message : String(err)}`); };
  const patch = (id: string, p: Parameters<typeof Api.patchSession>[1]) => Api.patchSession(id, p).catch(fail(t('sidebar.updateFailed')));
  /** Asks a name and creates the group; resolves to its id (null when cancelled or failed). */
  const newGroup = async (projectId: string): Promise<string | null> => {
    const name = prompt(t('sidebar.newGroupPrompt'))?.trim();
    if (!name) return null;
    try { return (await Api.createGroup(projectId, name)).id; } catch (err) { fail(t('sidebar.groupCreateFailed'))(err); return null; }
  };

  const renderSession = (s: SessionDTO, tag?: string): ReactElement => (
    <SessionRow key={s.id} session={s} selected={current === s.id} asking={asking.has(s.id) || s.state === 'waiting'} background={background.has(s.id)}
      onOpen={(id) => dispatch({ type: 'openSession', id })} onDelete={(id) => dispatch({ type: 'deleteSession', id })}
      onMenu={(id, x, y) => setMenu({ id, x, y })} groupTag={tag}
      onOpenReplace={(id) => dispatch({ type: 'openReplace', id })} onDesk={onDesk?.has(s.id) ?? false}
      line={state.lines[s.id]} cleared={state.lineCleared[s.id]} />
  );
  const ctx: NodeCtx = {
    ...collapse, renderSession,
    onNewSession: (projectId) => dispatch({ type: 'newSession', projectId }),
    onHide: (id) => dispatch({ type: 'hideProject', id }),
    onSetInactive: (id, inactive) => { Api.patchProject(id, { inactive }).catch(fail(t('sidebar.projectMoveFailed'))); },
    accounts: Object.values(state.accounts).sort((a, b) => a.sortOrder - b.sortOrder),
    onSetAccount: (id, accountId) => { Api.patchProject(id, { accountId }).catch(fail(t('sidebar.projectAccountFailed'))); },
    onDismiss: (ids) => { for (const id of ids) Api.dismissSession(id).catch((err) => console.error('dismiss failed', id, err)); },
    onNewGroup: (projectId) => { void newGroup(projectId); },
    onRenameGroup: (g) => {
      const name = prompt(t('sidebar.renameGroupPrompt'), g.name)?.trim();
      if (name && name !== g.name) Api.renameGroup(g.id, name).catch(fail(t('sidebar.groupRenameFailed')));
    },
    onDeleteGroup: (g) => {
      if (confirm(t('sidebar.deleteGroupConfirm', { name: g.name }))) Api.deleteGroup(g.id).catch(fail(t('sidebar.groupDeleteFailed')));
    },
    onDropSession: (sid, projectId, groupId) => {
      const s = state.sessions[sid];
      if (!s || s.projectId !== projectId || (s.groupId === groupId && s.archivedAt === null)) return;
      // Dropping an archived row on a group / the project brings it back as well.
      void patch(sid, s.archivedAt !== null ? { groupId, archived: false } : { groupId });
    },
  };
  const menuSession = menu ? state.sessions[menu.id] : undefined;

  return (
    <>
    <nav ref={navRef} id="sidebar" className="sidebar" aria-label="Session">
      <div className="side-head">
        <b>Session</b>
        <button type="button" className="btn add-project" data-testid="add-project" title={t('sidebar.addProject')} onClick={onAddProject}>{t('sidebar.addFolder')}</button>
        <button ref={toggleRef} type="button" className="ghost-icon" data-testid="sidebar-toggle" aria-expanded={pinned} aria-controls="sidebar"
          aria-label={pinned ? t('sidebar.hide') : t('sidebar.pin')} title={pinned ? undefined : t('sidebar.pin')} onClick={onHide}>{pinned ? '«' : '»'}</button>
      </div>
      {tree.length === 0 && <p className="hint">{t('sidebar.empty')}</p>}
      <div className="side-tree">{tree.map((item, i) => {
        const active = projectActive(item, now);
        const head = i === 0 || projectActive(tree[i - 1]!, now) !== active;
        return (
          <Fragment key={item.key}>
            {head && (active
              ? <div className="side-inactive" data-testid="active-header">{t('sidebar.active')}</div>
              : <div className="side-inactive" data-testid="inactive-header">{t('sidebar.inactive')}</div>)}
            <ProjectNode item={item} ctx={ctx} active={active} />
          </Fragment>
        );
      })}</div>
    </nav>
    {menu && menuSession && (
      <SessionMenu session={menuSession} groups={state.groups[menuSession.projectId] ?? []} x={menu.x} y={menu.y} onClose={closeMenu}
        onOpenReplace={() => dispatch({ type: 'openReplace', id: menuSession.id })}
        onMove={(groupId) => { void patch(menuSession.id, menuSession.archivedAt !== null ? { groupId, archived: false } : { groupId }); }}
        onNewGroup={() => { void newGroup(menuSession.projectId).then((id) => { if (id) void patch(menuSession.id, menuSession.archivedAt !== null ? { groupId: id, archived: false } : { groupId: id }); }); }}
        onArchive={(archived) => { void patch(menuSession.id, { archived }); }}
        onDelete={() => { if (confirm(t('sidebar.deleteSessionConfirm', { title: menuSession.title }))) dispatch({ type: 'deleteSession', id: menuSession.id }); }} />
    )}
    {/* Outside the scrolling nav: the crest stays put in the panel (sidebar-wrap / sidebar-peek) while the list scrolls. */}
    <ThemeBadge />
    </>
  );
}
