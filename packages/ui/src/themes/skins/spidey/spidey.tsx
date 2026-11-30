import { useEffect, useState, type CSSProperties } from 'react';
import { useStore } from '../../../state/store.ts';
import { useArt } from '../../art.ts';
import type { Skin } from '../../skin.ts';
import './spidey.css';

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

export default { Decor: SpideyDecor, Badge: SpideyBadge } satisfies Skin;
