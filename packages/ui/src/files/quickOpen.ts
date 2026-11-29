import { useSyncExternalStore } from 'react';

// A pending "open Quick Open" request: set by Ctrl/Cmd+P, consumed by the visible FilesPane once it has a root.
let requested = false;
const subs = new Set<() => void>();
/** Fired on every request, even when the flag is already set (an open box re-focuses its input). */
const onRequest = new Set<() => void>();
const set = (v: boolean) => {
  if (requested === v) return;
  requested = v;
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

export const requestQuickOpen = (): void => { set(true); onRequest.forEach((f) => f()); };
export const clearQuickOpen = (): void => set(false);
export function useQuickOpenRequest(): boolean {
  return useSyncExternalStore(subscribe, () => requested);
}
/** Calls `f` on each request while subscribed; returns the unsubscribe. */
export function onQuickOpenRequest(f: () => void): () => void {
  onRequest.add(f);
  return () => { onRequest.delete(f); };
}
