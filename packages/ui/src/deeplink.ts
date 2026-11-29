// Deep link into a session: `#session=<id>` (used by Ignition's notch to open the session waiting on you).
// A hash, not a query, so changing it on an open tab switches sessions without reloading the page.
export function sessionFromHash(hash: string): string | null {
  const id = new URLSearchParams(hash.replace(/^#/, '')).get('session');
  return id ? id : null;
}
