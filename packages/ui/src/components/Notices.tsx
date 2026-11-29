import { store, useStore } from '../state/store.ts';
import { dismissNotice } from '../state/reduce.ts';

/** Dismissable banners for events that must outlive whatever UI triggered them. Rendered once, near the topbar. */
export function Notices() {
  const notices = useStore((s) => s.notices);
  if (!notices.length) return null;
  return (
    <div className="notices">
      {notices.map((n) => (
        <div key={n.id} className="notice" data-testid="notice">
          <span>{n.text}</span>
          <button type="button" className="link" aria-label="Đóng thông báo" onClick={() => store.set((s) => dismissNotice(s, n.id))}>×</button>
        </div>
      ))}
    </div>
  );
}
