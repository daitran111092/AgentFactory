import { t } from '@af/shared';
import { useEffect, useState } from 'react';
import type { SessionDTO, SessionLineDTO } from '@af/shared';
import { clearedChip } from '../line/line-clear.ts';
import { modeIcon } from './format.ts';
import { Api } from '../api.ts';
import { Flag } from './Flag.tsx';
import { VendorMark } from './AccountCard.tsx';
import { StatusDot } from './StatusDot.tsx';

export interface SessionRowProps {
  session: SessionDTO;
  selected: boolean;
  asking: boolean;
  onOpen: (id: string) => void;
  onDelete?: (id: string) => void;
  line?: SessionLineDTO;
  /** Delivered roots cleared from this session's Worktree: the chip doesn't count them. */
  cleared?: string[];
  /** A subagent of this session is still running (main may already be idle). */
  background?: boolean;
  /** Right-click opens the session menu at (x, y); without it right-click asks to delete. */
  onMenu?: (id: string, x: number, y: number) => void;
  /** Group name shown as a tag (Archived rows remember where they came from). */
  groupTag?: string;
  /** Cmd/Ctrl+click: replace the focused pane of the active Desk (or go where the session already is). */
  onOpenReplace?: (id: string) => void;
  /** Open in another pane of the active Desk (not the focused one): a lighter mark than `selected`. */
  onDesk?: boolean;
}

/** dataTransfer type carrying a session id when a row is dragged onto a group / project header. */
export const SESSION_DRAG = 'application/x-af-session';

/**
 * One session line in the sidebar. Extracted out of Sidebar.tsx so the
 * visual-refinement and rename features can each own this file cleanly.
 * Every visual change to a session line belongs here.
 */
export function SessionRow({ session, selected, asking, onOpen, onDelete, line, cleared, background = false, onMenu, groupTag, onOpenReplace, onDesk = false }: SessionRowProps) {
  const icon = modeIcon(session.permissionMode);
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState('');
  const [displayTitle, setDisplayTitle] = useState<string | null>(null);
  const [displayFavorite, setDisplayFavorite] = useState<boolean | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const currentTitle = displayTitle ?? session.title;
  const currentFavorite = displayFavorite ?? session.favorite;

  // Reset the optimistic override once the server-driven prop catches up (WS session.updated).
  useEffect(() => { if (displayFavorite !== null && session.favorite === displayFavorite) setDisplayFavorite(null); }, [session.favorite, displayFavorite]);

  async function toggleFavorite(e: React.MouseEvent) {
    e.stopPropagation();
    const next = !currentFavorite;
    setDisplayFavorite(next); // optimistic; useEffect above clears once session.favorite matches
    try {
      await Api.patchSession(session.id, { favorite: next });
    } catch (err) {
      setDisplayFavorite(!next);
      setRowError(err instanceof Error ? err.message : String(err));
    }
  }

  function dismiss() {
    Api.dismissSession(session.id).catch((err) => setRowError(err instanceof Error ? err.message : String(err)));
  }

  function handleContextMenu(e: React.MouseEvent) {
    if (onMenu) { e.preventDefault(); onMenu(session.id, e.clientX, e.clientY); return; }
    if (!onDelete) return;
    e.preventDefault();
    if (window.confirm(t('sidebar.deleteSessionConfirm', { title: currentTitle }))) onDelete(session.id);
  }

  function startEdit(e: React.MouseEvent) {
    e.stopPropagation();
    setEditValue(currentTitle);
    setRowError(null);
    setEditing(true);
  }

  async function commitEdit() {
    const trimmed = editValue.trim();
    if (!trimmed) {
      cancelEdit();
      return;
    }
    const prevTitle = currentTitle;
    // Optimistic update
    setDisplayTitle(trimmed);
    setEditing(false);
    setSaving(true);
    try {
      await Api.patchSession(session.id, { title: trimmed });
      // Server will propagate via websocket; clear local override so WS wins
      setDisplayTitle(null);
    } catch (err) {
      // Revert on error
      setDisplayTitle(prevTitle);
      const msg = err instanceof Error ? err.message : String(err);
      setRowError(msg);
    } finally {
      setSaving(false);
    }
  }

  function cancelEdit() {
    setEditing(false);
    setEditValue('');
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    e.stopPropagation();
    if (e.key === 'Enter') { void commitEdit(); }
    else if (e.key === 'Escape') { cancelEdit(); }
  }

  function handleInputClick(e: React.MouseEvent) {
    e.stopPropagation();
  }

  return (
    <button
      type="button"
      key={session.id}
      data-testid="session-item"
      data-session-id={session.id}
      className={`side-item st-${session.state} ${selected ? 'sel' : ''}${onDesk && !selected ? ' row--on-desk' : ''} ${currentFavorite ? 'fav' : ''}`}
      onClick={(e) => {
        if (editing) return;
        if ((e.metaKey || e.ctrlKey) && onOpenReplace) onOpenReplace(session.id);
        else onOpen(session.id);
      }}
      onContextMenu={handleContextMenu}
      draggable={!editing}
      onDragStart={(e) => { e.dataTransfer.setData(SESSION_DRAG, session.id); e.dataTransfer.effectAllowed = 'move'; }}
      title={rowError ?? undefined}
      aria-busy={saving || undefined}
    >
      <StatusDot session={session} background={background} />
      {editing ? (
        <input
          className="side-title-input"
          value={editValue}
          autoFocus
          disabled={saving}
          onChange={e => setEditValue(e.target.value)}
          onBlur={() => { void commitEdit(); }}
          onKeyDown={handleKeyDown}
          onClick={handleInputClick}
          onSelect={e => e.stopPropagation()}
        />
      ) : (
        <span
          className="side-title"
          onDoubleClick={startEdit}
          title={t('sidebar.renameHint')}
        >
          {session.parentId && <span className="side-child" aria-hidden="true">↳ </span>}{session.vendor !== 'claude' && <VendorMark vendor={session.vendor} compact />}{currentTitle}
        </span>
      )}
      {groupTag && <span className="side-tag" data-testid="session-group-tag" title={`Group: ${groupTag}`}>{groupTag}</span>}
      {asking
        ? <Flag kind="ask" testId="session-ask" label={t('sidebar.rowAsk')} clearLabel="Clear" onClear={dismiss} />
        : line?.awaiting && <Flag kind="wave" testId="session-wave" title={line.awaiting.text} label={t('sidebar.rowWave')} clearLabel="Clear" onClear={dismiss} />}
      {icon && (
        <span className="mode-icon" data-testid="session-mode" title={icon.label}>
          {icon.char}
        </span>
      )}
      {line?.mode === 'superpowers' && (() => {
        const chip = clearedChip(line, cleared ?? []);
        return chip && (
          <span data-testid={`wf-chip-${session.id}`} className={`wf-chip ${chip.tone}`} title={line.awaiting ? line.awaiting.text : undefined}>
            {chip.text}
          </span>
        );
      })()}
      <span
        role="button"
        tabIndex={-1}
        data-testid="session-fav"
        className={`side-fav ${currentFavorite ? 'on' : ''}`}
        aria-pressed={currentFavorite ? 'true' : 'false'}
        aria-label={currentFavorite ? t('sidebar.unstar') : t('sidebar.star')}
        title={currentFavorite ? t('sidebar.unstar') : t('sidebar.star')}
        onClick={toggleFavorite}
      >
        {currentFavorite ? '★' : '☆'}
      </span>
    </button>
  );
}
