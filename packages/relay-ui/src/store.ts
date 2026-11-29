import type { AppEvent, BridgeSync, Interaction, RelayProject, RelayToPhone, SessionDTO, SessionGroupDTO } from '@af/shared';

export interface UiState {
  sessions: SessionDTO[]; interactions: Interaction[];
  messages: Record<string, AppEvent[]>; bridgeOnline: boolean; lastSeq: number;
  /** Per session: older messages exist on the Mac (history paging). */
  hasMore: Record<string, boolean>;
  /** Per session: count of history replies/errors, so a pending page request knows it was answered. */
  historyTick: Record<string, number>;
  projects: RelayProject[]; groups: SessionGroupDTO[];
  /** A live snapshot arrived in this page load (until then the list may come from the phone cache). */
  synced: boolean;
  /** Replies to createSession, by reqId (`new:*`): the new session id, or the error text. */
  created: Record<string, string>; createErrors: Record<string, string>;
}
const empty = (): UiState => ({ sessions: [], interactions: [], messages: {}, bridgeOnline: false, lastSeq: 0, hasMore: {}, historyTick: {}, projects: [], groups: [], synced: false, created: {}, createErrors: {} });

/** The session the Mac created for our createSession request, once its reply arrived (other phones' replies are ignored). */
export const createdSessionFor = (st: UiState, reqId: string): string | undefined => st.created[reqId];

export function createStore() {
  let state = empty();
  const subs = new Set<() => void>();
  const set = (next: UiState) => { state = next; for (const f of subs) f(); };

  function applyEvent(st: UiState, e: AppEvent): UiState {
    if (e.seq && e.seq <= st.lastSeq) return st;
    const lastSeq = Math.max(st.lastSeq, e.seq || 0);
    if (e.t === 'message.user' || e.t === 'message.assistant') {
      const arr = [...(st.messages[e.sessionId] ?? []), e];
      return { ...st, lastSeq, messages: { ...st.messages, [e.sessionId]: arr } };
    }
    if (e.t === 'session.created' || e.t === 'session.updated') {
      const rest = st.sessions.filter(s => s.id !== e.session.id);
      return { ...st, lastSeq, sessions: [...rest, e.session] };
    }
    if (e.t === 'session.removed') return { ...st, lastSeq, sessions: st.sessions.filter(s => s.id !== e.sessionId) };
    if (e.t === 'interaction.raised') { const rest = st.interactions.filter(i => i.id !== e.interaction.id); return { ...st, lastSeq, interactions: [...rest, e.interaction] }; }
    if (e.t === 'groups.updated') return { ...st, lastSeq, groups: [...st.groups.filter((g) => g.projectId !== e.projectId), ...e.groups] };
    if (e.t === 'interaction.resolved') return { ...st, lastSeq, interactions: st.interactions.filter(i => i.id !== e.interaction.id) };
    return { ...st, lastSeq };
  }

  return {
    getState: () => state,
    subscribe: (fn: () => void) => { subs.add(fn); return () => subs.delete(fn); },
    reset: () => set(empty()),
    /** The list saved by the last session on this phone: shown at once, never over a live snapshot. */
    applyCached(list: BridgeSync) {
      if (state.synced) return;
      set({ ...state, sessions: list.sessions, interactions: list.interactions, projects: list.projects, groups: list.groups });
    },
    applyServer(msg: RelayToPhone) {
      // A snapshot (first connect or a bridge re-sync) replaces the list but keeps loaded messages and pages.
      // A relay that restarted and has not heard from the bridge yet sends an incomplete list: keep ours (cache).
      if (msg.t === 'snapshot' && msg.synced === false) set({ ...state, bridgeOnline: msg.bridgeOnline });
      else if (msg.t === 'snapshot') set({ ...state, sessions: msg.sessions, interactions: msg.interactions, lastSeq: msg.lastSeq, bridgeOnline: msg.bridgeOnline,
        projects: msg.projects ?? state.projects, groups: msg.groups ?? state.groups, synced: true });
      else if (msg.t === 'event') set(applyEvent(state, msg.event));
      else if (msg.t === 'bridge') set({ ...state, bridgeOnline: msg.online });
      else if (msg.t === 'history') {
        // A page without beforeSeq is the newest page and replaces; an older page goes in front, deduped by seq.
        const cur = state.messages[msg.sessionId] ?? [];
        const have = new Set(cur.map((e) => e.seq));
        // The relay broadcasts every reply to every phone: an older page that does not continue from our
        // oldest message was asked by another phone and would leave a gap, so it is dropped.
        const tick = { ...state.historyTick, [msg.sessionId]: (state.historyTick[msg.sessionId] ?? 0) + 1 };
        const oldest = cur.length ? cur[0]!.seq : undefined;
        if (msg.beforeSeq !== undefined && msg.beforeSeq !== oldest) { set({ ...state, historyTick: tick }); return; }
        const next = msg.beforeSeq === undefined ? msg.events : [...msg.events.filter((e) => !have.has(e.seq)), ...cur];
        set({ ...state, messages: { ...state.messages, [msg.sessionId]: next }, hasMore: { ...state.hasMore, [msg.sessionId]: !!msg.hasMore }, historyTick: tick });
      }
      else if (msg.t === 'created') set({ ...state, created: { ...state.created, [msg.reqId]: msg.sessionId } });
      else if (msg.t === 'error' && msg.reqId?.startsWith('new:')) set({ ...state, createErrors: { ...state.createErrors, [msg.reqId]: msg.message } });
      else if (msg.t === 'error' && msg.reqId) {
        // History reqIds are "<sessionId>" or "<sessionId>:<beforeSeq>": an error ends that session's pending page.
        const sid = msg.reqId.split(':')[0]!;
        set({ ...state, historyTick: { ...state.historyTick, [sid]: (state.historyTick[sid] ?? 0) + 1 } });
      }
    },
  };
}
