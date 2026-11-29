/** What the UI is looking at, persisted for external readers (contract: docs/ui-presence.md). */
export interface PresenceValue { sessionId: string | null; focused: boolean; at: string }

interface ClientState { sessionId: string | null; focused: boolean; at: number }

/** Unchanged values are re-written (refreshing `at`) at most this often. */
export const PRESENCE_REFRESH_MS = 30_000;

/**
 * Aggregates per-client (tab/window) presence reports into one value: the most recent focused
 * client, else the most recent client (focused=false), else nothing open. Writes only on a
 * change of (sessionId, focused) or, for an unchanged value, at most every PRESENCE_REFRESH_MS.
 */
export class PresenceService {
  private clients = new Map<string, ClientState>();
  private written: PresenceValue | null = null;
  private writtenAt = 0;

  constructor(private d: { write: (json: string) => void; now?: () => number }) {}

  private now(): number { return this.d.now?.() ?? Date.now(); }

  report(clientId: string, sessionId: string | null, focused: boolean): void {
    const at = this.now();
    this.clients.set(clientId, { sessionId, focused, at });
    this.flush(at);
  }

  /** The client's tab closed or its /ws dropped: it no longer counts as focused. */
  disconnect(clientId: string): void {
    if (!this.clients.delete(clientId)) return;
    this.flush(this.now());
  }

  current(): PresenceValue | null { return this.written; }

  private aggregate(): { sessionId: string | null; focused: boolean } {
    let best: ClientState | null = null;
    for (const c of this.clients.values()) {
      if (!best || (c.focused && !best.focused) || (c.focused === best.focused && c.at >= best.at)) best = c;
    }
    // Nobody left: keep the last-known session, just not focused.
    return best ? { sessionId: best.sessionId, focused: best.focused } : { sessionId: this.written?.sessionId ?? null, focused: false };
  }

  private flush(now: number): void {
    const v = this.aggregate();
    const w = this.written;
    const changed = !w || w.sessionId !== v.sessionId || w.focused !== v.focused;
    if (!changed && now - this.writtenAt < PRESENCE_REFRESH_MS) return;
    this.written = { ...v, at: new Date(now).toISOString() };
    this.writtenAt = now;
    this.d.write(JSON.stringify(this.written));
  }
}
