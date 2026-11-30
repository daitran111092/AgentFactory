import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react';
import { useArt } from './art.ts';
import { useTheme } from './index.ts';
import { useStore } from '../state/store.ts';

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

/** One eye: a white-cored almond, and three puffs of smoke that only ever fly out of it. */
function YoneEye({ id, left, dir, core, smoke, tilt, delays, baseBegin, irisDelay }: { id: string; left: string; dir: 1 | -1; core: string; smoke: [string, string]; tilt: number; delays: number[]; baseBegin?: string; irisDelay?: string }) {
  return (
    <div className="y-eye" style={{ left, top: '44.6%' }}>
      <svg className="y-eyesvg" viewBox="-160 -120 320 200" width="320" height="200" style={{ left: -160, top: -120 }}>
        <defs>
          <radialGradient id={`y-core-${id}`}><stop offset="0" stopColor="#fff" /><stop offset=".35" stopColor="#fff" stopOpacity=".95" /><stop offset=".6" stopColor={core} stopOpacity=".9" /><stop offset="1" stopColor={core} stopOpacity="0" /></radialGradient>
          <linearGradient id={`y-sm-${id}`} x1="0" x2="1"><stop offset="0" stopColor={smoke[0]} stopOpacity="0" /><stop offset=".55" stopColor={smoke[1]} stopOpacity=".75" /><stop offset="1" stopColor="#fff" stopOpacity=".9" /></linearGradient>
          <filter id={`y-smoke-${id}`} x="-50%" y="-50%" width="200%" height="200%">
            <feTurbulence type="fractalNoise" baseFrequency="0.018 0.045" numOctaves="3" seed="4" result="n">
              <animate attributeName="baseFrequency" dur="7s" values="0.018 0.045;0.024 0.036;0.016 0.05;0.018 0.045" repeatCount="indefinite" begin={baseBegin} />
            </feTurbulence>
            <feDisplacementMap in="SourceGraphic" in2="n" scale="34" xChannelSelector="R" yChannelSelector="G" result="d" />
            <feGaussianBlur in="d" stdDeviation="3.2" />
          </filter>
          <filter id={`y-soft-${id}`} x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="4.5" /></filter>
        </defs>
        <g transform={`scale(${dir},1)`}>
          {delays.map((d) => (
            <g key={d} className="y-puff" style={{ animationDelay: `${d}s` }} filter={`url(#y-smoke-${id})`} fill="none" stroke={`url(#y-sm-${id})`} strokeLinecap="round">
              <path d="M-128 -92 C-108 -68 -88 -46 -62 -30 C-40 -17 -24 -8 -8 0" strokeWidth="12" />
            </g>
          ))}
        </g>
        <g transform={`rotate(${tilt})`}>
          <ellipse rx="40" ry="17" fill={`url(#y-core-${id})`} filter={`url(#y-soft-${id})`} opacity=".85" />
          <ellipse rx="26" ry="8.5" fill={`url(#y-core-${id})`} filter={`url(#y-soft-${id})`} className="y-iris" style={irisDelay ? { animationDelay: irisDelay } : undefined} />
        </g>
      </svg>
    </div>
  );
}

function YoneDecor() {
  const face = useArt('yone/yone-face.jpg');
  return (
    <>
      {face && <div className="y-facebox"><img className="y-face" src={face} alt="" /></div>}
      {face && (
        <div className="y-facebox y-eyes">
          <YoneEye id="b" left="37%" dir={1} core="#4aa8ff" smoke={['#2a4dff', '#4aa8ff']} tilt={14} delays={[0, -1.33, -2.67]} />
          <YoneEye id="r" left="63.6%" dir={-1} core="#ff3550" smoke={['#c0102a', '#ff3550']} tilt={-14} delays={[-0.7, -2.03, -3.37]} baseBegin="-3.1s" irisDelay="-2.3s" />
        </div>
      )}
      <div className="y-mist" />
      <div className="y-leaf" style={{ left: '92vw', top: '4vh', animationDuration: '19s' }} />
      <div className="y-leaf" style={{ left: '70vw', top: '30vh', animationDuration: '24s', animationDelay: '-8s' }} />
      <div className="y-leaf" style={{ left: '100vw', top: '50vh', animationDuration: '28s', animationDelay: '-3s', background: '#e0283f' }} />
      <div className="y-leaf" style={{ left: '85vw', top: '65vh', animationDuration: '22s', animationDelay: '-14s' }} />
    </>
  );
}

interface Spark { x: number; y: number; vx: number; vy: number; l: number; d: number }

/** Sparks flung off the ring's edge, white-hot then cooling to orange. Stops with the tab hidden or reduced motion. */
function Sparks() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    const ctx = cv?.getContext?.('2d');
    if (!cv || !ctx || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    let W = 0, H = 0, raf = 0, P: Spark[] = [];
    const fit = () => { W = cv.width = window.innerWidth; H = cv.height = window.innerHeight; };
    fit();
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const cx = W * .54, cy = H * .52, R = H * .42 * .86;
      for (let i = 0; i < 4; i++) {
        const a = Math.random() * Math.PI * 2, sp = 1.2 + Math.random() * 2.8;
        P.push({ x: cx + Math.cos(a) * R, y: cy + Math.sin(a) * R, vx: -Math.sin(a) * sp + Math.cos(a) * .6, vy: Math.cos(a) * sp + Math.sin(a) * .6, l: 1, d: .008 + Math.random() * .02 });
      }
      ctx.clearRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineWidth = 1.4;
      P = P.filter((p) => p.l > 0);
      for (const p of P) {
        p.x += p.vx; p.y += p.vy; p.vy += .015; p.l -= p.d;
        ctx.strokeStyle = p.l > .6 ? `rgba(255,${235 + 20 * p.l | 0},${150 + 100 * p.l | 0},${p.l})` : `rgba(255,${150 + 120 * p.l | 0},${40 * p.l | 0},${p.l})`;
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * 3, p.y - p.vy * 3); ctx.stroke();
      }
    };
    const onVis = () => { cancelAnimationFrame(raf); if (!document.hidden) frame(); };
    window.addEventListener('resize', fit);
    document.addEventListener('visibilitychange', onVis);
    frame();
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', fit); document.removeEventListener('visibilitychange', onVis); };
  }, []);
  return <canvas ref={ref} className="ds-sparks" data-testid="strange-sparks" />;
}

function StrangeDecor() {
  const ring = useArt('strange/mandala.png');
  return (
    <>
      <div className="ds-flare" />
      {ring && <div className="ds-mandala"><img className="c" src={ring} alt="" /><img className="b" src={ring} alt="" /><img className="a" src={ring} alt="" /></div>}
      <Sparks />
    </>
  );
}

const reduceMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Leg i of 8: hip on the body, knee out and up, foot out and down; mirrored for the right side. */
const LEGS = [[-4, -10, -15, -17], [-5, -4, -17, -6], [-5, 3, -17, 7], [-4, 8, -14, 18]];

/** A self-drawn spider, 40×40 around its centre. Legs come in pairs so CSS can twitch two of them. */
function Spider({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="-20 -20 40 40" width="56" height="56">
      <g fill="none" stroke="#05070a" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        {LEGS.map(([kx, ky, fx, fy], i) => (
          <g key={i} className={i === 0 || i === 3 ? 'sp-leg' : undefined} style={{ animationDelay: `${i * -.4}s` }}>
            <polyline points={`0,${ky! / 3} ${kx! * 1.6},${ky! - 3} ${fx},${fy}`} />
            <polyline points={`0,${ky! / 3} ${-kx! * 1.6},${ky! - 3} ${-fx!},${fy}`} />
          </g>
        ))}
      </g>
      <ellipse cx="0" cy="4" rx="5.2" ry="7" fill="#0b0d12" stroke="#e3262f" strokeWidth=".8" />
      <circle cx="0" cy="-5" r="3.6" fill="#0b0d12" stroke="#e3262f" strokeWidth=".8" />
      <path d="M-1.8 1 L0 3 L1.8 1 M0 3 V8 M-2 6 L0 8 L2 6" fill="none" stroke="#e3262f" strokeWidth=".7" />
      <circle cx="-1.3" cy="-5.6" r=".8" fill="#fff" /><circle cx="1.3" cy="-5.6" r=".8" fill="#fff" />
    </svg>
  );
}

/** [left %, max depth vh, period s, delay s, size scale]: kept to the window edges, clear of the chat column. */
const DANGLERS: [number, number, number, number, number][] = [[3, 34, 17, -3, .9], [93, 46, 22, -11, 1.1], [76, 20, 14, -6, .75]];

/** Spiders that drop on a silk line from the top, hang and bob, then climb back up. */
function Danglers() {
  return (
    <div className="sp-danglers" data-testid="spidey-danglers">
      {DANGLERS.map(([left, d, t, delay, k], i) => (
        <div key={i} className="sp-dangler" style={{ left: `${left}%`, '--d': `${d}vh`, '--t': `${t}s`, '--k': k, animationDelay: `${delay}s` } as CSSProperties}>
          <i className="sp-silk" style={{ animationDelay: `${delay}s` }} />
          <div className="sp-hang" style={{ animationDelay: `${delay}s` }}><Spider /></div>
        </div>
      ))}
    </div>
  );
}

/** Radial web around (0,0): spokes, then rings of threads that sag towards the centre between spokes. */
function webPath(r: number, spokes: number, rings: number, from = 0, to = Math.PI * 2): { spokes: string; rings: string[] } {
  const full = to - from >= Math.PI * 2 - 1e-6;
  const n = full ? spokes : spokes - 1;
  const ang = Array.from({ length: spokes }, (_, i) => from + (i / n) * (to - from));
  const pt = (a: number, rr: number) => `${(Math.cos(a) * rr).toFixed(1)} ${(Math.sin(a) * rr).toFixed(1)}`;
  const sp = ang.map((a) => `M0 0 L${pt(a, r)}`).join(' ');
  const rs = Array.from({ length: rings }, (_, k) => {
    const rr = r * (k + 1) / (rings + .4);
    let d = `M${pt(ang[0]!, rr)}`;
    const last = full ? spokes : spokes - 1;
    for (let i = 0; i < last; i++) {
      const a = ang[i]!, b = ang[(i + 1) % spokes]! + (full && i === spokes - 1 ? Math.PI * 2 : 0);
      d += ` Q${pt((a + b) / 2, rr * .82)} ${pt(b, rr)}`;
    }
    return d;
  });
  return { spokes: sp, rings: rs };
}

const SPLAT = webPath(46, 8, 3);

interface Shot { id: number; x1: number; y1: number; x2: number; y2: number }

/** Now and then a web line shoots in from a window edge and bursts into a small web that fades away. */
function WebShot() {
  const [shot, setShot] = useState<Shot | null>(null);
  useEffect(() => {
    if (reduceMotion()) return;
    let timer = 0, id = 0;
    const next = () => { timer = window.setTimeout(fire, 12000 + Math.random() * 8000); };
    const fire = () => {
      if (!document.hidden) {
        const W = window.innerWidth, H = window.innerHeight, left = Math.random() < .5;
        setShot({ id: ++id, x1: left ? -10 : W + 10, y1: H * (.25 + Math.random() * .6),
          x2: W * (left ? .2 + Math.random() * .35 : .45 + Math.random() * .35), y2: H * (.2 + Math.random() * .55) });
      }
      next();
    };
    timer = window.setTimeout(fire, 2500);
    return () => window.clearTimeout(timer);
  }, []);
  if (!shot) return null;
  return (
    <svg key={shot.id} className="sp-shot" data-testid="spidey-shot" width="100%" height="100%">
      <line className="sp-shot-line" x1={shot.x1} y1={shot.y1} x2={shot.x2} y2={shot.y2} pathLength={1} />
      <g transform={`translate(${shot.x2} ${shot.y2})`}>
        <g className="sp-splat" onAnimationEnd={(e) => { if (e.animationName === 'sp-splat') setShot(null); }}>
          <path d={SPLAT.spokes} /><path d={SPLAT.rings.join(' ')} />
        </g>
      </g>
    </svg>
  );
}

const CORNER = webPath(250, 7, 5, 0, Math.PI / 2);
/** Dew drops where a ring meets a spoke: [ring, spoke of 7]. */
const DEW: [number, number][] = [[1, 2], [2, 4], [3, 1], [3, 3], [4, 5], [0, 4]];

/** A quarter web in a window corner: threads draw themselves in, a glint runs over them, dew twinkles. */
function CornerWeb({ id, className }: { id: string; className: string }) {
  const still = reduceMotion();
  return (
    <svg className={`sp-cweb ${className}`} viewBox="0 0 260 260" width="260" height="260">
      <defs>
        <linearGradient id={`sp-glint-${id}`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="260" y2="260">
          <stop offset=".35" stopColor="#dfe6f0" stopOpacity=".22" />
          <stop offset=".5" stopColor="#fff" stopOpacity=".75" />
          <stop offset=".65" stopColor="#dfe6f0" stopOpacity=".22" />
          {!still && <animateTransform attributeName="gradientTransform" type="translate" values="-260 -260; 260 260; 260 260" keyTimes="0; .6; 1" dur="7s" repeatCount="indefinite" />}
        </linearGradient>
      </defs>
      <g fill="none" stroke={`url(#sp-glint-${id})`} strokeWidth="1.1" strokeLinecap="round">
        <path className="sp-thread" d={CORNER.spokes} pathLength={1} />
        {CORNER.rings.map((d, i) => <path key={i} className="sp-thread" d={d} pathLength={1} style={{ animationDelay: `${.5 + i * .25}s` }} />)}
      </g>
      {DEW.map(([ring, spoke], i) => {
        const rr = 250 * (ring + 1) / 5.4, a = spoke / 6 * Math.PI / 2;
        return <circle key={i} className="sp-dew" cx={Math.cos(a) * rr} cy={Math.sin(a) * rr} r="1.6" style={{ animationDelay: `${i * -.9}s` }} />;
      })}
    </svg>
  );
}

function SpideyDecor() {
  const bg = useArt('spidey/spider-venom-bg.jpg');
  return (
    <>
      {bg && <img className="sp-bg" src={bg} alt="" />}
      <CornerWeb id="tr" className="tr" />
      <CornerWeb id="br" className="br" />
      <Danglers />
      <WebShot />
    </>
  );
}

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

const DECOR: Record<string, () => ReactElement | null> = {
  jinx: JinxDecor, 'jinx-blue': JinxDecor, yone: YoneDecor, strange: StrangeDecor, spidey: SpideyDecor, xmas: XmasDecor,
};

/** The chosen theme's background layer. Only that theme is mounted: no DOM, animation or canvas loop for the others. */
export function ThemeDecor() {
  const Decor = DECOR[useTheme()];
  return Decor ? <div className="theme-decor" aria-hidden="true" data-testid="theme-decor"><Decor /></div> : null;
}

function JinxBadge() {
  const src = useArt('jinx/signature.png');
  return src ? <img className="badge-jinx" src={src} alt="" /> : null;
}

function YoneBadge() {
  const mask = useArt('yone/mask.png');
  const blade = useArt('yone/azakana.png');
  const katana = useArt('yone/katana.svg');
  if (!mask) return null;
  return (
    <div className="badge-yone">
      {katana && <img className="sw" src={katana} alt="" style={{ transform: 'translateX(-50%) rotate(36deg)' }} />}
      {blade && <img className="sw" src={blade} alt="" style={{ transform: 'translateX(-50%) rotate(-36deg) scaleX(-1)' }} />}
      <img className="m" src={mask} alt="" />
    </div>
  );
}

function StrangeBadge() {
  const src = useArt('strange/emblem.png');
  return src ? <div className="badge-strange"><div className="ds-halo" /><img src={src} alt="" /></div> : null;
}

/** Spider-sense: jagged strokes radiating from the crest's head while any session is running. */
const TINGLES = [-150, -115, -65, -30, 30, 150];

function SpideyBadge() {
  const src = useArt('spidey/spider-logo.svg');
  const sensing = useStore((s) => Object.values(s.sessions).some((x) => x.state === 'running'));
  return (
    <div className="badge-spidey" data-testid="spidey-badge" data-sensing={sensing || undefined}>
      <div className="crest">
        {src ? <><img className="back" src={src} alt="" /><img src={src} alt="" /></> : <Spider className="crest-own" />}
      </div>
      {sensing && (
        <svg className="sp-sense" data-testid="spidey-sense" viewBox="-100 -100 200 200">
          {TINGLES.map((a, i) => (
            <g key={a} transform={`rotate(${a})`}>
              <path className="sp-tingle" d="M48 0 l7 -5 l6 6 l7 -6 l6 6 l7 -5" style={{ animationDelay: `${i * -.2}s` }} />
            </g>
          ))}
        </svg>
      )}
    </div>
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

const BADGE: Record<string, () => ReactElement | null> = {
  jinx: JinxBadge, 'jinx-blue': JinxBadge, yone: YoneBadge, strange: StrangeBadge, spidey: SpideyBadge, xmas: XmasBadge,
};

/** Crest at the foot of the sidebar, behind its content. */
export function ThemeBadge() {
  const Badge = BADGE[useTheme()];
  return Badge ? <div className="theme-badge" aria-hidden="true"><Badge /></div> : null;
}
