// Weld paths (spec decision 13): each arm wanders up and down its part on its own irregular, smooth path —
// a sum of sines with incommensurate frequencies per seed — never a regular ping-pong, never in step with the other arm.
const rand = (seed: number) => { let s = (seed * 9301 + 49297) % 233280; return () => ((s = (s * 9301 + 49297) % 233280) / 233280); };

export function weldPath(seed: number): (t: number, still: boolean) => { y01: number; dx: number } {
  const r = rand(seed + 1);
  const waves = [0.23, 0.41, 0.67].map((f) => ({ f: f * (0.8 + 0.4 * r()), ph: r() * Math.PI * 2, a: 0.5 + 0.5 * r() }));
  const side = { f: 0.37 * (0.8 + 0.4 * r()), ph: r() * Math.PI * 2 };
  const norm = waves.reduce((s, w) => s + w.a, 0);
  return (t, still) => {
    if (still) return { y01: 0.5, dx: 0 };
    const v = waves.reduce((s, w) => s + w.a * Math.sin(t * w.f * Math.PI * 2 + w.ph), 0) / norm;   // −1..1
    return { y01: 0.5 + 0.42 * v, dx: 0.06 * Math.sin(t * side.f * Math.PI * 2 + side.ph) };
  };
}
