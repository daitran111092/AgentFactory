import { useState } from 'react';

/** Topbar opt-in for browser notifications; shown only while the permission is still undecided. */
export function EnableNotifications() {
  const [perm, setPerm] = useState(typeof Notification === 'undefined' ? 'denied' : Notification.permission);
  if (perm !== 'default') return null;
  return (
    <button type="button" className="btn ghost" data-testid="enable-notifications" onClick={() => Notification.requestPermission().then(setPerm)}>Bật thông báo</button>
  );
}
