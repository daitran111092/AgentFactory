import { useEffect, useMemo, useRef, type ReactElement, type Ref } from 'react';
import type { SessionDTO } from '@af/shared';
import type { UiState } from '../state/reduce.ts';
import { askingSessions, buildSidebarTree } from '../sidebar/tree.ts';
import { ancestorsOf, useCollapse } from '../sidebar/useCollapse.ts';
import { AccountCard } from './AccountCard.tsx';
import { SessionRow } from './SessionRow.tsx';
import { ProjectNode } from './sidebar/ProjectNode.tsx';
import { ThemeBadge } from '../themes/Decor.tsx';
import type { NodeCtx } from './sidebar/ctx.ts';

export type SidebarAction =
  | { type: 'openSession'; id: string }
  | { type: 'newSession'; projectId: string }
  | { type: 'hideProject'; id: string }
  | { type: 'deleteSession'; id: string };

interface Props {
  state: UiState;
  dispatch: (action: SidebarAction) => void;
  current?: string | null;
  onManageAccounts?: () => void;
  onAddProject?: () => void;
  onHide?: () => void;
  /** App focuses the `«` toggle after the rail's `»` unmounts. */
  toggleRef?: Ref<HTMLButtonElement>;
  /** false = hover peek overlay: the header toggle becomes `»` (pin open). */
  pinned?: boolean;
}

export function Sidebar({ state, dispatch, current = null, onManageAccounts = () => {}, onAddProject = () => {}, onHide = () => {}, toggleRef, pinned = true }: Props) {
  const tree = useMemo(() => buildSidebarTree(state), [state.projects, state.sessions, state.interactions, state.agents]);
  const asking = useMemo(() => askingSessions(state), [state.interactions]);
  // Sessions whose main finished its turn while background subagents keep working.
  const background = useMemo(() => new Set(Object.values(state.agents).filter((a) => a.ref !== 'main' && a.status === 'running').map((a) => a.sessionId)), [state.agents]);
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

  const renderSession = (s: SessionDTO): ReactElement => (
    <SessionRow key={s.id} session={s} selected={current === s.id} asking={asking.has(s.id)} background={background.has(s.id)}
      onOpen={(id) => dispatch({ type: 'openSession', id })} onDelete={(id) => dispatch({ type: 'deleteSession', id })} />
  );
  const ctx: NodeCtx = {
    ...collapse, renderSession,
    onNewSession: (projectId) => dispatch({ type: 'newSession', projectId }),
    onHide: (id) => dispatch({ type: 'hideProject', id }),
  };

  return (
    <nav ref={navRef} id="sidebar" className="sidebar" aria-label="Session">
      <div className="side-head">
        <b>Session</b>
        <button type="button" className="btn add-project" data-testid="add-project" title="Thêm thư mục dự án" onClick={onAddProject}>+ Thư mục</button>
        <button ref={toggleRef} type="button" className="ghost-icon" data-testid="sidebar-toggle" aria-expanded={pinned} aria-controls="sidebar"
          aria-label={pinned ? 'Ẩn Session' : 'Ghim mở Session'} title={pinned ? undefined : 'Ghim mở'} onClick={onHide}>{pinned ? '«' : '»'}</button>
      </div>
      {tree.length === 0 && <p className="hint">Chưa có session. Bấm '+ Thư mục' để thêm dự án.</p>}
      <ThemeBadge />
      <div className="side-tree">{tree.map((item) => <ProjectNode key={item.key} item={item} ctx={ctx} />)}</div>
      <AccountCard accounts={state.accounts} settings={state.settings} onManage={onManageAccounts} />
    </nav>
  );
}
