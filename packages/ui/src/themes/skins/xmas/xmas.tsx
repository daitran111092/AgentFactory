import { useEffect, useRef, type CSSProperties } from 'react';
import type { Skin } from '../../skin.ts';
import './xmas.css';

interface Flake { x: number; y: number; r: number; v: number; s: number; p: number }

/** Snow on a canvas: small flakes fall fast, big ones drift slow. Stops with the tab hidden or reduced motion. */
function Snow() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    const ctx = cv?.getContext?.('2d');
    if (!cv || !ctx || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    let W = 0, H = 0, raf = 0, F: Flake[] = [];
    const flake = (y: number): Flake => {
      const r = .8 + Math.random() ** 2 * 3.2;
      return { x: Math.random() * W, y, r, v: .25 + r * .22, s: .4 + Math.random() * .8, p: Math.random() * 6.3 };
    };
    const fit = () => {
      W = cv.width = window.innerWidth; H = cv.height = window.innerHeight;
      F = Array.from({ length: Math.round(W * H / 9000) }, () => flake(Math.random() * H));
    };
    fit();
    let t = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      t += .01;
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = '#fff';
      for (const f of F) {
        f.y += f.v; f.x += Math.sin(t * f.s + f.p) * .35 + .12;
        if (f.y > H + 4) Object.assign(f, flake(-4));
        if (f.x > W + 4) f.x = -4;
        ctx.globalAlpha = .35 + f.r * .15;
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2); ctx.fill();
      }
    };
    const onVis = () => { cancelAnimationFrame(raf); if (!document.hidden) frame(); };
    window.addEventListener('resize', fit);
    document.addEventListener('visibilitychange', onVis);
    frame();
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', fit); document.removeEventListener('visibilitychange', onVis); };
  }, []);
  return <canvas ref={ref} className="xm-snow" data-testid="xmas-snow" />;
}

const BULBS = ['#ff4d5a', '#ffd36b', '#4fd08a', '#5ab8ff'];

/** A garland swagged across the top of the window: wire, then bulbs that blink in turn. */
function Garland() {
  const n = 24;
  const sag = (i: number) => Math.sin((i / (n - 1)) * Math.PI * 4) ** 2 * 26;
  const wire = Array.from({ length: 97 }, (_, i) => `${(i / 96) * 100},${4 + Math.sin((i / 96) * Math.PI * 4) ** 2 * 26}`).join(' ');
  return (
    <div className="xm-garland">
      <svg viewBox="0 0 100 40" preserveAspectRatio="none"><polyline points={wire} fill="none" stroke="#1d3a2c" strokeWidth="1.2" vectorEffect="non-scaling-stroke" /></svg>
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className="xm-bulb" style={{ left: `${(i / (n - 1)) * 100}%`, top: 4 + sag(i), '--c': BULBS[i % 4], animationDelay: `${(i % 4) * -.45}s` } as CSSProperties} />
      ))}
    </div>
  );
}

function XmasDecor() {
  return (
    <>
      <div className="xm-moon" />
      <svg className="xm-hills" viewBox="0 0 1000 120" preserveAspectRatio="none">
        <path d="M0 70 Q160 20 330 62 T660 50 T1000 58 V120 H0 Z" fill="#dbe9f5" opacity=".1" />
        <path d="M0 92 Q220 52 470 88 T1000 80 V120 H0 Z" fill="#eef6ff" opacity=".16" />
      </svg>
      <Garland />
      <Snow />
    </>
  );
}

const ORNAMENTS: [number, number, string][] = [[50, 52, '#ff4d5a'], [38, 74, '#ffd36b'], [62, 80, '#5ab8ff'], [30, 104, '#ff4d5a'], [52, 110, '#4fd08a'], [72, 102, '#ffd36b'], [24, 134, '#5ab8ff'], [44, 140, '#ffd36b'], [64, 136, '#ff4d5a'], [80, 130, '#4fd08a']];

/** A pine of three tiers with a glowing star and twinkling baubles, all drawn here. */
function XmasBadge() {
  return (
    <div className="badge-xmas">
      <svg viewBox="0 0 100 170" width="150" height="255">
        <defs><linearGradient id="xm-pine" x1="0" x2="1"><stop offset="0" stopColor="#1f6b45" /><stop offset=".5" stopColor="#2e8c5a" /><stop offset="1" stopColor="#17573a" /></linearGradient></defs>
        <rect x="44" y="150" width="12" height="16" rx="2" fill="#6b3f22" />
        <path d="M50 24 L74 66 H62 L84 104 H70 L94 148 H6 L30 104 H16 L38 66 H26 Z" fill="url(#xm-pine)" />
        <path d="M30 70 Q50 82 68 64 M22 108 Q50 124 78 102 M14 146 Q52 160 90 140" fill="none" stroke="#f4efe6" strokeWidth="1.6" strokeDasharray="2 3" opacity=".7" />
        {ORNAMENTS.map(([x, y, c], i) => <circle key={i} className="xm-orn" cx={x} cy={y} r="3.6" fill={c} style={{ animationDelay: `${i * -.37}s` }} />)}
        <path className="xm-star" d="M50 6 L54.7 17.5 L67 18 L57.4 25.6 L60.8 37.5 L50 30.6 L39.2 37.5 L42.6 25.6 L33 18 L45.3 17.5 Z" fill="#ffd36b" />
      </svg>
    </div>
  );
}

export default { Decor: XmasDecor, Badge: XmasBadge } satisfies Skin;
