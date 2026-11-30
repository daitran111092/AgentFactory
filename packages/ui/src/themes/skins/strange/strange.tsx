import { useEffect, useRef } from 'react';
import { useArt } from '../../art.ts';
import type { Skin } from '../../skin.ts';
import './strange.css';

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

function StrangeBadge() {
  const src = useArt('strange/emblem.png');
  return src ? <div className="badge-strange"><div className="ds-halo" /><img src={src} alt="" /></div> : null;
}

export default { Decor: StrangeDecor, Badge: StrangeBadge } satisfies Skin;
