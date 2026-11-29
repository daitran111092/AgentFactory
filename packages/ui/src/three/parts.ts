/**
 * The rocket in N task-sized parts (spec §5 "Chia bộ phận"): contiguous runs in assembly order, balanced by triangles.
 * Up to groups.length: merge whole groups; up to the part count: split into runs of single parts; beyond: reuse parts.
 */
export function splitParts(groups: number[][], tris: (part: number) => number, n: number): number[][] {
  const want = Math.max(1, Math.floor(n));
  const parts = groups.flat();
  if (want === groups.length) return groups.map((g) => [...g]);
  if (want > parts.length) return Array.from({ length: want }, (_, i) => [parts[Math.floor((i * parts.length) / want)]]);
  const units = want < groups.length ? groups : parts.map((p) => [p]);
  return balance(units, (u) => u.reduce((s, p) => s + tris(p), 0), want).map((run) => run.flat());
}

/** Split `units` into `n` non-empty contiguous runs, each close to total/n weight. */
function balance<T>(units: T[], weight: (u: T) => number, n: number): T[][] {
  const out: T[][] = [];
  let i = 0;
  let left = units.reduce((s, u) => s + weight(u), 0);
  for (let k = n; k > 0; k--) {
    const target = left / k;
    const run: T[] = [units[i++]]; let w = weight(run[0]);
    // Keep adding while it brings the run closer to the target and leaves ≥ 1 unit per remaining run.
    while (i < units.length - (k - 1) && Math.abs(w + weight(units[i]) - target) <= Math.abs(w - target)) { w += weight(units[i]); run.push(units[i++]); }
    if (k === 1) while (i < units.length) run.push(units[i++]);
    out.push(run); left -= w;
  }
  return out;
}
