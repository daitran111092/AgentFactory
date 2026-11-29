// "Đi tới" in the right column's Pinned tab: the panel lives in App, the transcript (and its turns) in ChatView.
type Listener = (sessionId: string, seq: number) => void;
const listeners = new Set<Listener>();

export const requestPinJump = (sessionId: string, seq: number): void => { listeners.forEach((f) => f(sessionId, seq)); };
/** Calls `f` on each jump request while subscribed; returns the unsubscribe. */
export function onPinJump(f: Listener): () => void {
  listeners.add(f);
  return () => { listeners.delete(f); };
}
