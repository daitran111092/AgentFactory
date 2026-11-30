import { useArt } from '../../art.ts';
import type { Skin } from '../../skin.ts';
import './yone.css';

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

export default { Decor: YoneDecor, Badge: YoneBadge } satisfies Skin;
