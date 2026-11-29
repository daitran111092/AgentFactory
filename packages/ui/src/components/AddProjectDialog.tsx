import { useEffect, useState } from 'react';
import type { ProjectDTO } from '@af/shared';
import { Api, ApiError, type SuggestedProject } from '../api.ts';

const PATH_ERROR = 'Đường dẫn không hợp lệ. Hãy nhập đường dẫn tuyệt đối tới một thư mục đang tồn tại.';
const GENERIC_ERROR = 'Không thêm được thư mục. Vui lòng thử lại.';
const PICK_ERROR = 'Chọn ít nhất một mục ở trên hoặc nhập một đường dẫn.';

declare global {
  /** Set by the desktop app's preload; absent in a browser. */
  interface Window { afDesktop?: { pickFolder(): Promise<string | null> } }
}

export interface AddProjectDialogProps {
  open: boolean;
  onClose: () => void;
  onAdded: (project: ProjectDTO) => void;
}

/** "Thêm thư mục" — pick from ~/.claude/projects/ suggestions and/or type an absolute path. */
export function AddProjectDialog({ open, onClose, onAdded }: AddProjectDialogProps) {
  const [suggested, setSuggested] = useState<SuggestedProject[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPicked(new Set());
    setCustom('');
    setError(null);
    Api.getSuggested().then(setSuggested).catch(() => setSuggested([]));
  }, [open]);

  // This is a plain div, not a native <dialog>: own Esc here.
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

  function toggle(root: string, checked: boolean) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (checked) next.add(root); else next.delete(root);
      return next;
    });
  }

  async function add() {
    const c = custom.trim();
    // picked ∪ custom, deduped — typing a path that's also checked above should only POST once.
    const roots = [...new Set(c ? [...picked, c] : picked)];
    if (roots.length === 0) { setError(PICK_ERROR); return; }

    setBusy(true);
    setError(null);
    const remaining = new Set(roots);
    try {
      for (const root of roots) {
        onAdded(await Api.addProject(root));
        remaining.delete(root);
      }
      onClose();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 400 ? PATH_ERROR : GENERIC_ERROR);
      // Drop whatever already succeeded so a retry (after fixing the failing one) doesn't re-POST it.
      setPicked((prev) => new Set([...prev].filter((r) => remaining.has(r))));
      if (c && !remaining.has(c)) setCustom('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog" role="dialog" aria-label="Thêm thư mục" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Thêm thư mục</h2>
        <form onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <p className="hint">Gợi ý dựa trên các thư mục bạn đã từng chạy Claude Code (~/.claude/projects/):</p>
          {suggested.length === 0 ? (
            <p className="hint">Không có gợi ý nào.</p>
          ) : (
            <div className="suggested-list">
              {suggested.map((s) => (
                <label key={s.root} className={`suggested-row ${!s.exists || busy ? 'disabled' : ''}`}>
                  <input
                    type="checkbox"
                    aria-label={s.name}
                    disabled={!s.exists || busy}
                    checked={picked.has(s.root)}
                    onChange={(e) => toggle(s.root, e.target.checked)}
                  />
                  <span className="suggested-name">{s.name}</span>
                  <span className="muted">{s.root}</span>
                  {s.hidden && <span className="muted" data-testid="suggested-hidden">(đang ẩn — thêm để hiện lại)</span>}
                  {!s.exists && <span className="warn">(không tồn tại)</span>}
                </label>
              ))}
            </div>
          )}
          <div className="custom-path">
            <label htmlFor="add-project-custom">Hoặc nhập đường dẫn khác:</label>
            {window.afDesktop && (
              <button type="button" className="btn" data-testid="pick-folder" disabled={busy}
                onClick={() => void window.afDesktop!.pickFolder().then((p) => { if (p) setCustom(p); })}>Chọn thư mục…</button>
            )}
            <input
              id="add-project-custom"
              type="text"
              placeholder="Đường dẫn tuyệt đối, ví dụ /Users/ban/Projects/ten-du-an"
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              onKeyDown={(e) => {
                // Belt-and-suspenders: real browsers already submit the form natively on Enter
                // here (a single-line text field + a submit button), but jsdom's fireEvent
                // doesn't run that default action, so drive it explicitly and suppress the
                // native one to avoid a double POST where it *is* supported.
                if (e.key === 'Enter') { e.preventDefault(); void add(); }
              }}
              disabled={busy}
            />
          </div>
          {error && <div className="error" role="alert">{error}</div>}
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>Huỷ</button>
            <button type="submit" className="btn primary" disabled={busy}>Thêm</button>
          </div>
        </form>
      </div>
    </div>
  );
}
