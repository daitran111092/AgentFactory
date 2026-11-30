import { useEffect, useMemo, useState } from 'react';
import { useArt } from '../../art.ts';
import type { Skin } from '../../skin.ts';
import './jinx.css';

/* Self-drawn 100×100 doodles for the graffiti wall. */
const DOODLES: Record<string, string> = {
  skull: '<path d="M30 30 L24 9 M42 26 L40 5 M58 26 L61 5 M70 30 L77 9"/><path d="M22 55 C18 24 82 24 78 55 C78 66 71 70 66 72 L66 83 L34 83 L34 72 C29 70 22 66 22 55 Z"/>',
  monkey: '<circle cx="22" cy="48" r="10"/><circle cx="78" cy="48" r="10"/><circle cx="50" cy="52" r="25"/><path d="M42 28 L39 15 M50 27 V12 M58 28 L62 15 M39 42 l8 8 m0 -8 l-8 8 M54 42 l8 8 m0 -8 l-8 8"/>',
  bolt: '<path d="M58 4 L34 52 L54 52 L38 96 L76 38 L54 38 L70 4 Z"/>',
  star: '<path d="M50 8 L74 90 L10 38 L90 38 L26 90 Z"/>',
  x: '<path d="M22 22 L78 78 M78 22 L22 78"/>',
  arrow: '<path d="M5 75 L30 40 L50 66 L84 18 M84 18 L68 22 M84 18 L82 34"/>',
  chev: '<path d="M8 30 L28 50 L8 70 M34 30 L54 50 L34 70 M60 30 L80 50 L60 70"/>',
  grin: '<path d="M8 42 Q50 86 92 42 Q50 64 8 42 Z M26 50 L28 62 M40 55 L41 68 M55 56 L55 68 M70 52 L68 62 M30 20 l8 8 m0 -8 l-8 8 M62 20 l8 8 m0 -8 l-8 8"/>',
  bunny: '<path d="M40 46 L30 4 L47 42 M60 46 L70 4 L53 42"/><circle cx="50" cy="64" r="20"/><path d="M40 57 l6 6 m0 -6 l-6 6 M54 57 l6 6 m0 -6 l-6 6 M44 74 Q50 79 56 74"/>',
  heart: '<path d="M50 86 C10 56 14 18 50 40 C86 18 90 56 50 86 Z"/>',
  swirl: '<path d="M50 50 m-5 0 a5 5 0 1 1 10 0 a10 10 0 1 1 -20 0 a16 16 0 1 1 32 0 a22 22 0 1 1 -44 0"/>',
  burst: '<path d="M50 10 L57 38 L84 22 L64 46 L92 56 L62 60 L72 88 L50 66 L28 88 L38 60 L8 56 L36 46 L16 22 L43 38 Z"/>',
};
const WORDS = ['HA HA!', 'BOOM!', 'JINX', 'POW POW', 'GET JINXED', 'NOT CRAZY', 'YOUR FAULT', 'BLA BLA', 'HA', 'KA-BOOM', 'ZAP!'];
const COLORS: [string, number][] = [['#4fb6ff', 9], ['#ff2eaa', 5], ['#3ee6c9', 2], ['#ffc93c', 1.5], ['#a45cff', 2]];

/** ~50 doodles and words on a seeded grid: the same wall every time for a given window size. */
export function graffiti(W: number, H: number): string {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const total = COLORS.reduce((a, c) => a + c[1], 0);
  const color = () => { let r = rnd() * total; for (const [c, w] of COLORS) if ((r -= w) < 0) return c; return COLORS[0]![0]; };
  const shapes = Object.keys(DOODLES);
  const cols = 8, rows = 6;
  let out = '';
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const x = (c + .15 + rnd() * .7) * W / cols, y = (r + .15 + rnd() * .7) * H / rows;
    const rot = (rnd() - .5) * 50, col = color(), op = (.28 + rnd() * .3).toFixed(2);
    if (rnd() < .3) {
      out += `<text x="${x}" y="${y}" transform="rotate(${rot} ${x} ${y})" fill="${col}" opacity="${op}" font-size="${16 + rnd() * 18}" font-family="${rnd() < .5 ? 'Rock Salt' : 'Permanent Marker'}">${pick(WORDS)}</text>`;
    } else {
      const sz = 34 + rnd() * 46, k = sz / 100;
      out += `<g transform="translate(${x - sz / 2} ${y - sz / 2}) rotate(${rot} ${sz / 2} ${sz / 2}) scale(${k})" fill="none" stroke="${col}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" opacity="${op}">${DOODLES[pick(shapes)]}</g>`;
    }
  }
  return out;
}

function useWindowSize(): { w: number; h: number } {
  const [s, setS] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const on = () => setS({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return s;
}

function JinxDecor() {
  const { w, h } = useWindowSize();
  const wall = useMemo(() => graffiti(w, h), [w, h]);
  const monkey = useArt('jinx/monkey.png');
  return (
    <>
      <div className="jx-word">JINX</div>
      <div className="jx-halo" />
      <svg className="jx-wall" data-testid="jinx-wall" xmlns="http://www.w3.org/2000/svg">
        <defs><filter id="jx-rough"><feTurbulence type="fractalNoise" baseFrequency="0.04" numOctaves="2" seed="3" /><feDisplacementMap in="SourceGraphic" scale="3.5" /></filter></defs>
        <g filter="url(#jx-rough)" dangerouslySetInnerHTML={{ __html: wall }} />
      </svg>
      {monkey && <img className="jx-monkey" src={monkey} alt="" />}
    </>
  );
}

function JinxBadge() {
  const src = useArt('jinx/signature.png');
  return src ? <img className="badge-jinx" src={src} alt="" /> : null;
}

export default { Decor: JinxDecor, Badge: JinxBadge } satisfies Skin;
