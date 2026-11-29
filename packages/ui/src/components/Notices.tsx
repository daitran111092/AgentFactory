import { t } from '@af/shared';
import { store, useStore } from '../state/store.ts';
import { dismissNotice } from '../state/reduce.ts';

/** Dismissable banners for events that must outlive whatever UI triggered them — e.g. a gate
 *  answer whose routing to a session failed (the interaction itself is already resolved and its
 *  inbox card gone by the time we know that). Rendered once, near the topbar. */
export function Notices() {
  const notices = useStore((s) => s.notices);
  if (!notices.length) return null;
  return (
    <div className="notices">
      {notices.map((n) => (
        <div key={n.id} className="notice" data-testid="notice">
          <span>{n.text}</span>
          <button type="button" className="link" aria-label={t('notice.dismiss')} onClick={() => store.set((s) => dismissNotice(s, n.id))}>×</button>
        </div>
      ))}
    </div>
  );
}
