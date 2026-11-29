import { useEffect, useState } from 'react';
import type { SessionDTO } from '@af/shared';
import { STATE_LABEL, modeIcon } from './format.ts';
import { Api } from '../api.ts';

export interface SessionRowProps {
  session: SessionDTO;
  selected: boolean;
  asking: boolean;
  onOpen: (id: string) => void;
  onDelete?: (id: string) => void;
  /** A subagent of this session is still running (main may already be idle). */
  background?: boolean;
}

/**
 * One session line in the sidebar. Extracted out of Sidebar.tsx so the
 * visual-refinement and rename features can each own this file cleanly.
 * Every visual change to a session line belongs here.
 */
export function SessionRow({ session, selected, asking, onOpen, onDelete, background = false }: SessionRowProps) {
  const icon = modeIcon(session.permissionMode);
  // Purple = a turn finished and you haven't looked yet ("Mark Done" / a new message clears it). Errors stay red.
  const parked = session.state === 'idle' || session.state === 'suspended';
  // Background subagents still working ⇒ the session is running, whatever main's turn says.
  const bgRunning = background && parked;
  const review = !bgRunning && session.needsReview && parked;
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

  function handleContextMenu(e: React.MouseEvent) {
    if (!onDelete) return;
    e.preventDefault();
    if (window.confirm(`Xoá session "${currentTitle}"?`)) onDelete(session.id);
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
      className={`side-item st-${session.state} ${selected ? 'sel' : ''} ${currentFavorite ? 'fav' : ''}`}
      onClick={() => { if (!editing) onOpen(session.id); }}
      onContextMenu={handleContextMenu}
      title={rowError ?? undefined}
      aria-busy={saving || undefined}
    >
      <i className={`dot ${review ? 'review' : bgRunning ? 'running' : session.state}`} aria-label={review ? 'Xong · cần xem' : bgRunning ? 'Subagent đang chạy' : STATE_LABEL[session.state] ?? session.state} />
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
          title="Nhấn đúp để đổi tên"
        >
          {currentTitle}
        </span>
      )}
      {icon && (
        <span className="mode-icon" data-testid="session-mode" title={icon.label}>
          {icon.char}
        </span>
      )}
      {asking && <span className="ask" aria-label="Đang chờ bạn">?</span>}
      <span
        role="button"
        tabIndex={-1}
        data-testid="session-fav"
        className={`side-fav ${currentFavorite ? 'on' : ''}`}
        aria-pressed={currentFavorite ? 'true' : 'false'}
        aria-label={currentFavorite ? 'Bỏ đánh dấu' : 'Đánh dấu'}
        title={currentFavorite ? 'Bỏ đánh dấu' : 'Đánh dấu'}
        onClick={toggleFavorite}
      >
        {currentFavorite ? '★' : '☆'}
      </span>
    </button>
  );
}
