export type BeltTone = 'ask' | 'run' | 'idle';
export const BELT_COLOR: Record<BeltTone, string> = { ask: '#F5A524', run: '#39FF14', idle: '#27324a' };

export const beltTone = (asks: number, running: number): BeltTone => (asks > 0 ? 'ask' : running > 0 ? 'run' : 'idle');

/** Cubic bezier a→b with horizontal tangents at both ends (the reference "flow" look), as a polyline. */
export function bezierPoints(a: [number, number], b: [number, number], steps = 24): [number, number][] {
  const dx = (b[0] - a[0]) * 0.5;
  const c1: [number, number] = [a[0] + dx, a[1]];
  const c2: [number, number] = [b[0] - dx, b[1]];
  const out: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    const x = u * u * u * a[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * b[0];
    const y = u * u * u * a[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * b[1];
    out.push([Math.round(x * 100) / 100, Math.round(y * 100) / 100]);
  }
  return out;
}

/** Points every `spacing` along the polyline, starting at `offset` (0 ≤ offset < spacing). */
export function sampleByArcLength(points: [number, number][], spacing: number, offset: number): [number, number][] {
  const out: [number, number][] = [];
  if (points.length < 2 || spacing <= 0) return out;
  let next = offset, walked = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const [x0, y0] = points[i], [x1, y1] = points[i + 1];
    const len = Math.hypot(x1 - x0, y1 - y0);
    while (len > 0 && next <= walked + len + 1e-9) {
      const k = (next - walked) / len;
      out.push([Math.round((x0 + (x1 - x0) * k) * 100) / 100, Math.round((y0 + (y1 - y0) * k) * 100) / 100]);
      next += spacing;
    }
    walked += len;
  }
  return out;
}
