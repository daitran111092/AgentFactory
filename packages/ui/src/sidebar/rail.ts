import type { Interaction, SessionDTO, SessionLineDTO } from '@af/shared';

export interface RailWait { ids: string[]; titles: string[]; oldest: string }
export interface RailWaiting { wave: RailWait | null; ask: RailWait | null }
export interface RailSource {
  sessions: Record<string, SessionDTO>;
  lines: Record<string, SessionLineDTO>;
  interactions: Record<string, Interaction>;
}

// Compare instants, not strings (mixed `Z` / `+07:00`); unparsable ⇒ newest.
const ts = (iso: string): number => { const t = Date.parse(iso); return Number.isNaN(t) ? Infinity : t; };

/** 👋: the session's line is waiting on the user. */
export const isAwaiting = (line: SessionLineDTO | undefined): boolean => !!line?.awaiting;

const pack = (sessions: Record<string, SessionDTO>, since: Map<string, string>): RailWait | null => {
  const ids = [...since.keys()].filter((id) => sessions[id])
    .sort((a, b) => (ts(since.get(a)!) === ts(since.get(b)!) ? (a < b ? -1 : a > b ? 1 : 0) : ts(since.get(a)!) < ts(since.get(b)!) ? -1 : 1));
  return ids.length ? { ids, titles: ids.map((id) => sessions[id]!.title), oldest: ids[0]! } : null;
};

/** Which sessions wait on you (collapsed rail icons): 👋 = line.awaiting, 💬 = pending question. Longest-waiting first. */
export function waitingOnRail(src: RailSource): RailWaiting {
  const wave = new Map<string, string>();
  for (const [id, line] of Object.entries(src.lines)) if (isAwaiting(line)) wave.set(id, line.awaiting!.since);
  const ask = new Map<string, string>();
  for (const it of Object.values(src.interactions)) {
    if (!it.sessionId) continue;
    const prev = ask.get(it.sessionId);
    if (prev === undefined || ts(it.createdAt) < ts(prev)) ask.set(it.sessionId, it.createdAt);
  }
  return { wave: pack(src.sessions, wave), ask: pack(src.sessions, ask) };
}
