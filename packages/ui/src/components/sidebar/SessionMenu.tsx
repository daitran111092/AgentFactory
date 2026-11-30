import { t } from '@af/shared';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { SessionDTO, SessionGroupDTO } from '@af/shared';

export interface SessionMenuProps {
  session: SessionDTO;
  groups: SessionGroupDTO[];
  x: number; y: number;
  onMove(groupId: string | null): void;
  onNewGroup(): void;
  onArchive(archived: boolean): void;
  onDelete(): void;
  onClose(): void;
  /** First item "Replace current pane": same as Cmd/Ctrl+click on the row. */
  onOpenReplace?(): void;
}

/** A right-click popover at (x, y), kept on screen; closes on an outside click or Escape. Portalled to <body>:
 *  inside the sidebar it would sit in the sidebar's stacking context, under the chat pane. */
export function PopMenu({ x, y, rows, testId, onClose, children }: { x: number; y: number; rows: number; testId: string; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [onClose]);
  const top = Math.max(4, Math.min(y, window.innerHeight - 16 - 28 * rows));
  const left = Math.max(4, Math.min(x, window.innerWidth - 220));
  return createPortal(<div ref={ref} className="side-menu" role="menu" data-testid={testId} style={{ top, left }}>{children}</div>, document.body);
}

const SUB_W = 240;

/** A menu row that opens a second-level menu on its right on hover (or click / →), flipped left near the screen edge.
 *  The submenu is a DOM child of the row's PopMenu, so PopMenu's outside-click check still covers it. */
export function SubMenu({ label, rows, testId, children }: { label: ReactNode; rows: number; testId: string; children: ReactNode }) {
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  // Closing waits a beat so the pointer can cross the small gap between the row and the submenu.
  const closing = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keep = () => { if (closing.current) clearTimeout(closing.current); closing.current = null; };
  const close = () => { keep(); closing.current = setTimeout(() => setAt(null), 150); };
  useEffect(() => keep, []);
  const open = () => {
    keep();
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const left = r.right + SUB_W + 4 > window.innerWidth ? Math.max(4, r.left - SUB_W - 2) : r.right + 2;
    setAt({ top: Math.max(4, Math.min(r.top - 4, window.innerHeight - 16 - 28 * rows)), left });
  };
  return (
    <div ref={ref} className="side-sub" onMouseEnter={open} onMouseLeave={close}>
      <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={!!at} data-testid={`${testId}-trigger`} className={at ? 'on' : ''}
        onClick={() => (at ? setAt(null) : open())} onKeyDown={(e) => { if (e.key === 'ArrowRight') open(); if (e.key === 'ArrowLeft') setAt(null); }}>
        <span className="side-sub-label">{label}</span><span aria-hidden className="side-sub-arrow">▸</span>
      </button>
      {at && <div className="side-menu sub" role="menu" data-testid={testId} style={at}>{children}</div>}
    </div>
  );
}

/** Right-click menu of a sidebar session: move to a group, Archive / Unarchive, delete. */
export function SessionMenu({ session, groups, x, y, onMove, onNewGroup, onArchive, onDelete, onClose, onOpenReplace }: SessionMenuProps) {
  const run = (fn: () => void) => () => { onClose(); fn(); };
  const archived = session.archivedAt !== null;
  return (
    <PopMenu x={x} y={y} rows={groups.length + (onOpenReplace ? 7 : 5)} testId="session-menu" onClose={onClose}>
      {onOpenReplace && <>
        <button type="button" role="menuitem" data-testid="menu-replace-pane" onClick={run(onOpenReplace)}>{t('sidebar.replacePane')}</button>
        <hr />
      </>}
      <div className="side-menu-label">{t('sidebar.moveToGroup')}</div>
      {groups.map((g) => (
        <button key={g.id} type="button" role="menuitem" className={session.groupId === g.id ? 'on' : ''} disabled={session.groupId === g.id}
          onClick={run(() => onMove(g.id))}>{session.groupId === g.id ? '✓ ' : ''}{g.name}</button>
      ))}
      {session.groupId !== null && <button type="button" role="menuitem" onClick={run(() => onMove(null))}>{t('sidebar.removeFromGroup')}</button>}
      <button type="button" role="menuitem" onClick={run(onNewGroup)}>{t('sidebar.newGroup')}</button>
      <hr />
      <button type="button" role="menuitem" data-testid="menu-archive" onClick={run(() => onArchive(!archived))}>{archived ? 'Unarchive' : 'Archive'}</button>
      <button type="button" role="menuitem" className="danger" onClick={run(onDelete)}>{t('sidebar.deleteSession')}</button>
    </PopMenu>
  );
}
