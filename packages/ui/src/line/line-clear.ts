import type { SessionLineDTO } from '@af/shared';
import { buildWorkTree } from './work-tree.ts';
import { lineChip } from './line-scene.ts';

const CLEARED_KEY = 'af.lineCleared';

/** Roots of the work tree whose whole branch is done (the rows reading "Ready to launch"): what the clear button hides. */
export function deliveredRoots(line: SessionLineDTO): string[] {
  return buildWorkTree(line).filter((n) => n.steps.every((s) => s.status === 'done')).map((n) => n.unit.id);
}

/** The line minus the cleared roots: their whole branch (by parent chain) and the workers bound to it. UI only. */
export function withoutCleared(line: SessionLineDTO, cleared: string[]): SessionLineDTO {
  if (!cleared.length) return line;
  const byId = new Map(line.units.map((u) => [u.id, u]));
  const gone = new Set(cleared);
  const hidden = new Set<string>();
  for (const u of line.units) {
    let top = u;
    for (let i = 0; top.parentId && byId.has(top.parentId) && i < line.units.length; i++) top = byId.get(top.parentId)!;
    if (gone.has(top.id)) hidden.add(u.id);
  }
  if (!hidden.size) return line;
  return {
    ...line,
    units: line.units.filter((u) => !hidden.has(u.id)),
    workers: line.workers.filter((w) => !w.unitId || !hidden.has(w.unitId)),
  };
}

/** The sidebar chip of the line as you left it: cleared work doesn't count; nothing of this session left ⇒ no chip. */
export function clearedChip(line: SessionLineDTO, cleared: string[]): ReturnType<typeof lineChip> {
  const shown = withoutCleared(line, cleared);
  if (shown !== line && !shown.awaiting && shown.units.every((u) => u.id.startsWith('bl:'))) return null;
  return lineChip(shown);
}

export function loadAllCleared(): Record<string, string[]> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(CLEARED_KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, string[]>) : {};
  } catch { return {}; }
}

export function loadCleared(sessionId: string): string[] {
  const ids = loadAllCleared()[sessionId];
  return Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : [];
}

export function saveCleared(sessionId: string, ids: string[]): void {
  try { localStorage.setItem(CLEARED_KEY, JSON.stringify({ ...loadAllCleared(), [sessionId]: ids })); } catch { /* storage full/denied: keep in memory only */ }
}
