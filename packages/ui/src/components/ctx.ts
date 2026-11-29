export type CtxLevel = 'ok' | 'warn' | 'bad';
/** neutral < 70 %, amber 70–85 %, red ≥ 85 %. */
export function ctxLevel(used: number, window: number): CtxLevel {
  const r = used / window;
  return r >= 0.85 ? 'bad' : r >= 0.7 ? 'warn' : 'ok';
}
/** Context fill as a whole percent; null while unknown (or the window is, or an input is not finite). */
export function ctxPercent(used: number | null, window: number | null): number | null {
  return used == null || !window || !Number.isFinite(used) || !Number.isFinite(window) ? null : Math.round((used / window) * 100);
}
