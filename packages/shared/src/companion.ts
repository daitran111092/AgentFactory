// Ignition Companion wire contract (shared by the AF daemon, relay, Ignition and the Android app).
// All JSON. Dates are ISO-8601 strings, except `date` and `deadline`, which are `yyyy-MM-dd`.

export type CompanionKind = 'today' | 'tray' | 'agents';
export interface Envelope<T> { kind: CompanionKind; generatedAt: string; data: T }

export interface SectionStatus { status: 'ready' | 'unavailable'; message?: string }
export interface TodayData {
  date: string;
  importantDays: { title: string }[];
  meetings: SectionStatus & { timed: { title: string; start: string; end: string }[]; allDay: { title: string }[] };
  tasks: SectionStatus & { projects: { project: string; epics: { epic: string;
           tasks: { key: string | null; title: string; status: string }[] }[] }[] };
}
export interface TrayData {
  groups: { project: string; items: {
    id: string; title: string; state: 'queued' | 'reading' | 'ready' | 'failed';
    urgency?: 'low' | 'normal' | 'high'; deadline?: string; nextStep?: string; createdAt: string }[] }[];
  snoozed: number;
}
export interface AgentItem { id: string; kind: 'blocked' | 'yourTurn' | 'approval' | 'forgotten';
  project: string; title: string; since: string; sessionId?: string }
export interface AgentRow { id: string; project: string; title: string; updatedAt: string }
export interface AgentsData {
  active: AgentItem[]; lowPriority: AgentItem[]; inReview: AgentRow[]; running: AgentRow[];
  alert: { ids: string[]; count: number; title: string } | null;
  quiet: boolean;
}
export interface CompanionDevice { id: string; name: string; tokenHash: string; fcmToken: string | null;
  notify: boolean; pairedAt: string }
export interface CompanionState { today?: Envelope<TodayData>; tray?: Envelope<TrayData>;
  agents?: Envelope<AgentsData>; devices: CompanionDevice[];
  pairing: { codeHash: string; expiresAt: string } | null }

const KINDS: readonly string[] = ['today', 'tray', 'agents'];
export function isCompanionKind(x: unknown): x is CompanionKind {
  return typeof x === 'string' && KINDS.includes(x);
}

/** Validate an untrusted envelope body for the given kind; throws Error('bad envelope: <reason>'). */
export function parseEnvelope(kind: CompanionKind, body: unknown): Envelope<unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new Error('bad envelope: not an object');
  const b = body as Record<string, unknown>;
  if (b.kind !== kind) throw new Error(`bad envelope: kind mismatch (expected ${kind})`);
  if (typeof b.generatedAt !== 'string' || Number.isNaN(Date.parse(b.generatedAt))) throw new Error('bad envelope: generatedAt');
  if (typeof b.data !== 'object' || b.data === null || Array.isArray(b.data)) throw new Error('bad envelope: data');
  return { kind, generatedAt: b.generatedAt, data: b.data };
}
