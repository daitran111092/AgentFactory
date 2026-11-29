import { Api, clientId } from '../api.ts';

/** While focused, re-report this often so the daemon refreshes `at` (readers treat > 90 s as stale). */
export const PRESENCE_HEARTBEAT_MS = 30_000;

let sessionId: string | null = null;
let started = false;

const visible = () => document.visibilityState === 'visible';
const focusedNow = () => document.hasFocus() && visible();

function send(focused: boolean, keepalive = false): void {
  Api.presence({ clientId, sessionId, focused }, keepalive).catch(() => { /* display-only: next event/heartbeat retries */ });
}

/** The session the user is working with in this tab (null = none open). Reports right away on change. */
export function setPresenceSession(id: string | null): void {
  if (id === sessionId) return;
  sessionId = id;
  if (started) send(focusedNow());
}

/** Re-report the current state, e.g. after the event socket reconnects (the daemon may have restarted). */
export function resyncPresence(): void {
  if (started) send(focusedNow());
}

/** Reports focus/blur/visibility changes and heartbeats while focused. Returns the stop function. */
export function startPresence(): () => void {
  started = true;
  const onFocus = () => send(visible());
  const onBlur = () => send(false);
  const onVisibility = () => send(focusedNow());
  const onHide = () => send(false, true);
  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onBlur);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onHide);
  const timer = setInterval(() => { if (focusedNow()) send(true); }, PRESENCE_HEARTBEAT_MS);
  send(focusedNow());
  return () => {
    started = false;
    clearInterval(timer);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('blur', onBlur);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onHide);
  };
}
