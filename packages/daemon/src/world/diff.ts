import type { Slice, GateSignal } from '@af/shared';

export interface WorldDiff {
  added: Slice[];
  updated: Slice[];
  removed: string[];        // sliceId
  newGates: GateSignal[];
  closedGateIds: string[];  // interaction ids
}

export interface PendingGateRef { id: string; text: string }

/** Accepts anything shaped like a GateSignal's identity (sliceId + source) — e.g. an
 *  Interaction's gate payload, which carries the same two fields but isn't a GateSignal. */
export function gateKey(g: { sliceId: string; source: string }): string { return `${g.sliceId}::${g.source}`; }

function sameSlice(a: Slice, b: Slice): boolean {
  return a.lifecycle === b.lifecycle
    && a.lifecycleRaw === b.lifecycleRaw
    && a.currentStage === b.currentStage
    && a.nextHumanGate === b.nextHumanGate
    && a.title === b.title
    && a.branch === b.branch
    && a.hasPendingGate === b.hasPendingGate
    && a.kind === b.kind
    && a.productKey === b.productKey
    && a.zoneKey === b.zoneKey
    && JSON.stringify(a.gates ?? null) === JSON.stringify(b.gates ?? null)
    && sameArr(a.components, b.components);
}

function sameArr(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function computeDiff(
  prev: Slice[],
  next: Slice[],
  prevGates: Map<string, PendingGateRef>,  // gateKey → pending interaction (id + current text)
  nextGates: GateSignal[],
): WorldDiff {
  const prevMap = new Map(prev.map((s) => [s.id, s]));
  const nextMap = new Map(next.map((s) => [s.id, s]));

  const added: Slice[] = [];
  const updated: Slice[] = [];
  const removed: string[] = [];

  for (const s of next) {
    const before = prevMap.get(s.id);
    if (!before) added.push(s);
    else if (!sameSlice(before, s)) updated.push(s);
  }
  for (const s of prev) if (!nextMap.has(s.id)) removed.push(s.id);

  const nextByKey = new Map(nextGates.map((g) => [gateKey(g), g] as const));
  const closedGateIds: string[] = [];
  const newGates: GateSignal[] = [];
  // A pending gate closes when its signal is gone — or when the same slice+source now asks a
  // different question (the inbox must show the current ask, not a stale one): close + re-raise.
  for (const [key, ref] of prevGates) {
    const next = nextByKey.get(key);
    if (!next) closedGateIds.push(ref.id);
    else if (next.text !== ref.text) { closedGateIds.push(ref.id); newGates.push(next); }
  }
  for (const g of nextGates) if (!prevGates.has(gateKey(g))) newGates.push(g);

  return { added, updated, removed, newGates, closedGateIds };
}
