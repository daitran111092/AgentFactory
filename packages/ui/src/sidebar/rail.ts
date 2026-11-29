import type { Interaction, SessionDTO } from '@af/shared';

export interface RailWait { ids: string[]; titles: string[]; oldest: string }
export interface RailSource {
  sessions: Record<string, SessionDTO>;
  interactions: Record<string, Interaction>;
}

// Compare instants, not strings (mixed `Z` / `+07:00`); unparsable ⇒ newest.
const ts = (iso: string): number => { const t = Date.parse(iso); return Number.isNaN(t) ? Infinity : t; };

/** Sessions with a pending question (collapsed rail 💬). Longest-waiting first. */
export function waitingOnRail(src: RailSource): RailWait | null {
  const since = new Map<string, string>();
  for (const it of Object.values(src.interactions)) {
    if (!it.sessionId) continue;
    const prev = since.get(it.sessionId);
    if (prev === undefined || ts(it.createdAt) < ts(prev)) since.set(it.sessionId, it.createdAt);
  }
  const ids = [...since.keys()].filter((id) => src.sessions[id])
    .sort((a, b) => (ts(since.get(a)!) === ts(since.get(b)!) ? (a < b ? -1 : a > b ? 1 : 0) : ts(since.get(a)!) < ts(since.get(b)!) ? -1 : 1));
  return ids.length ? { ids, titles: ids.map((id) => src.sessions[id]!.title), oldest: ids[0]! } : null;
}
