import { t } from '@af/shared';
import { useEffect, useState } from 'react';
import type { ProjectDTO } from '@af/shared';
import { Api, ApiError } from '../api.ts';

const PATH_ERROR = () => t('project.pathError');
const GENERIC_ERROR = () => t('project.addError');
const PICK_ERROR = () => t('project.pickError');

export interface AddProjectDialogProps {
  open: boolean;
  onClose: () => void;
  onAdded: (project: ProjectDTO) => void;
}

const baseName = (root: string) => root.split('/').filter(Boolean).pop() ?? root;

/** "Thêm thư mục" — opens the native Finder chooser, then lets the user name the project. */
export function AddProjectDialog({ open, onClose, onAdded }: AddProjectDialogProps) {
  const [root, setRoot] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setRoot(null);
    setName('');
    setError(null);
    Api.pickFolder()
      .then(({ root: picked }) => {
        if (!live) return;
        if (!picked) { onClose(); return; } // cancelled in Finder
        setRoot(picked);
        setName(baseName(picked));
      })
      .catch(() => { if (live) setError(PICK_ERROR()); });
    return () => { live = false; };
    // onClose is a fresh closure every App render — re-running would reopen Finder.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // M1: this is a plain div, not a native <dialog> — Esc must not fall through to the map (climb
  // a tier) or the app (nothing there listens for it, but the principle is the same): own it here.
  // Captured on `window` so it runs before any bubble-phase listener registered on window earlier
  // (MapView's Esc handler mounts once at map-mount time, well before this dialog opens) — capture
  // always finishes before bubbling starts, so registration order can't race this.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  async function add() {
    if (!root) return;
    const n = name.trim();
    setBusy(true);
    setError(null);
    try {
      let project = await Api.addProject(root);
      if (n && n !== project.name) project = await Api.patchProject(project.id, { name: n });
      onAdded(project);
      onClose();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 400 ? PATH_ERROR() : GENERIC_ERROR());
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog" role="dialog" aria-label={t('project.addFolder')} onMouseDown={(e) => e.stopPropagation()}>
        <h2>{t('project.addFolder')}</h2>
        {!root ? (
          <>
            {!error && <p className="hint">{t('project.choosing')}</p>}
            {error && <div className="error" role="alert">{error}</div>}
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={onClose}>{t('project.cancel')}</button>
            </div>
          </>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); void add(); }}>
            <p className="hint muted">{root}</p>
            <div className="custom-path">
              <label htmlFor="add-project-name">{t('project.name')}</label>
              <input
                id="add-project-name"
                type="text"
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={busy}
              />
            </div>
            {error && <div className="error" role="alert">{error}</div>}
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={onClose} disabled={busy}>{t('project.cancel')}</button>
              <button type="submit" className="btn primary" disabled={busy}>{t('project.add')}</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
