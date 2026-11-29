import type { AppEvent, AppEventBody, Interaction, InteractionAnswer, SessionDTO, SessionGroupDTO } from './index.ts';

/** Deny-by-default allowlist of event types the bridge may send to the relay. */
export const RELAY_EVENT_TYPES: ReadonlySet<AppEventBody['t']> = new Set<AppEventBody['t']>([
  'session.created', 'session.updated', 'session.removed', 'session.reviewed',
  'message.user', 'message.assistant', 'turn.finished',
  'interaction.raised', 'interaction.resolved',
]);

/** Strip tool detail from permission and question interactions; gates pass through. */
export function redactInteraction(i: Interaction): Interaction {
  // Spawn proposals: the relay shows counts/titles only, never the prompts (nor edited prompts in the answer).
  if (i.payload.kind === 'spawn' || i.payload.kind === 'spawn_batch') {
    const payload = i.payload.kind === 'spawn'
      ? { ...i.payload, prompt: '' }
      : { ...i.payload, rows: i.payload.rows.map((r) => ({ ...r, prompt: '' })) };
    let answer = i.answer;
    if (answer?.kind === 'spawn') { const { prompt: _p, ...rest } = answer; answer = rest; }
    else if (answer?.kind === 'spawn_batch') answer = { ...answer, rows: answer.rows.map(({ prompt: _p, ...rest }) => rest) };
    return { ...i, payload, answer };
  }
  if (i.payload.kind !== 'permission' && i.payload.kind !== 'question') return i;
  return { ...i, payload: { ...i.payload, input: {}, toolUseId: null } };
}

/** Map an AF event to what may leave the machine, or null to drop it entirely. */
export function redactForRelay(ev: AppEvent): AppEvent | null {
  if (!RELAY_EVENT_TYPES.has(ev.t)) return null;
  if (ev.t === 'interaction.raised' || ev.t === 'interaction.resolved') {
    return { ...ev, interaction: redactInteraction(ev.interaction) };
  }
  return ev;
}

// ─── Wire protocol (JSON over WSS) ───────────────────────────────────────────
/** A project as the phone needs it: just enough to title a section. */
export interface RelayProject { id: string; name: string }
/** Full state the bridge sends on every connect: non-archived sessions, pending (redacted) interactions, their projects and groups. */
export interface BridgeSync { sessions: SessionDTO[]; interactions: Interaction[]; projects: RelayProject[]; groups: SessionGroupDTO[] }
export type BridgeToRelay =
  | { t: 'hello'; lastSeq: number }
  | ({ t: 'sync' } & BridgeSync)
  | { t: 'event'; event: AppEvent }                                    // already redacted
  | { t: 'history'; reqId: string; sessionId: string; events: AppEvent[]; beforeSeq?: number; hasMore?: boolean }; // already redacted

export type RelayToBridge =
  | { t: 'ack'; seq: number }
  | { t: 'cmd'; cmd: RelayCmd };

export type RelayCmd =
  | { t: 'sendMessage'; sessionId: string; text: string }
  | { t: 'answer'; interactionId: string; answer: InteractionAnswer }
  | { t: 'getHistory'; reqId: string; sessionId: string; beforeSeq?: number; limit?: number }
  | { t: 'interrupt'; sessionId: string };

export type RelayToPhone =
  | { t: 'snapshot'; sessions: SessionDTO[]; interactions: Interaction[]; lastSeq: number; bridgeOnline: boolean; projects?: RelayProject[]; groups?: SessionGroupDTO[];
      /** false = this relay has not had a bridge sync since it started (its list is incomplete). */ synced?: boolean }
  | { t: 'event'; event: AppEvent }                                    // live delta (redacted)
  | { t: 'history'; reqId: string; sessionId: string; events: AppEvent[]; beforeSeq?: number; hasMore?: boolean }
  | { t: 'bridge'; online: boolean }
  | { t: 'error'; message: string; reqId?: string };
