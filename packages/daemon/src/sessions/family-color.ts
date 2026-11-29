import type { SessionDTO } from '@af/shared';

/** Family color keys (spec session-spawn "Màu gia đình"); the UI maps each key to a color. Order = tie-break order. */
export const FAMILY_PALETTE = ['sky', 'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink'] as const;

/** Color for a session getting its first child: the least-used color among active families (tie → palette order).
 *  A family = a colored session plus its descendants sharing that color; it is active while any member is not done. */
export function pickFamilyColor(sessions: SessionDTO[]): string {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const rootOf = (s: SessionDTO): string => {
    let cur = s;
    const seen = new Set<string>();
    for (;;) {
      const up = cur.parentId ? byId.get(cur.parentId) : undefined;
      if (!up || up.familyColor !== s.familyColor || seen.has(up.id)) return cur.id;
      seen.add(cur.id);
      cur = up;
    }
  };
  const active = new Map<string, string>(); // family root id → color, for families with a member not done
  for (const s of sessions) if (s.familyColor && s.state !== 'done') active.set(rootOf(s), s.familyColor);
  const uses = new Map<string, number>();
  for (const c of active.values()) uses.set(c, (uses.get(c) ?? 0) + 1);
  let best: string = FAMILY_PALETTE[0];
  for (const c of FAMILY_PALETTE) if ((uses.get(c) ?? 0) < (uses.get(best) ?? 0)) best = c;
  return best;
}
