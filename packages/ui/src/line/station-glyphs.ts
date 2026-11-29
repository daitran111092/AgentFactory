/**
 * Workflow line glyphs, one per station (mockup docs/mockups/workflow-station-anims.html). Each draws inside the
 * machine's local box (−55..55 × −45..45; header strip −45..−23, glyph area y −20..42).
 * `lit`: coloured (running / waiting for you); `anim`: moving (running, motion allowed). Not lit ⇒ muted, still.
 */
type Ctx = CanvasRenderingContext2D;
export type StationGlyph = (c: Ctx, t: number, lit: boolean, anim: boolean, progress?: number) => void;

const ROOT = ['#C084FC', '#60A5FA', '#F472B6', '#34D399', '#FBBF24'];
const C = { panel: '#222c43', panel2: '#26314b', ink: '#0e1320', hub: '#F5C451', dim: '#46536f', dim2: '#2e3850' };
const FONT = '"Chakra Petch", "Be Vietnam Pro", sans-serif';
const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const easeOut = (k: number) => 1 - Math.pow(1 - k, 3);
const col = (lit: boolean, c: string) => (lit ? c : C.dim);

function rr(c: Ctx, x: number, y: number, w: number, h: number, r: number | number[]) { c.beginPath(); c.roundRect(x, y, w, h, r); }
function diamondPath(c: Ctx, x: number, y: number, r: number) {
  c.beginPath(); c.moveTo(x, y - r * 1.15); c.lineTo(x + r * 1.15, y); c.lineTo(x, y + r * 1.15); c.lineTo(x - r * 1.15, y); c.closePath();
}
function spark(c: Ctx, x: number, y: number, s: number) {
  c.beginPath(); c.moveTo(x, y - s); c.lineTo(x + s * 0.28, y - s * 0.28); c.lineTo(x + s, y); c.lineTo(x + s * 0.28, y + s * 0.28);
  c.lineTo(x, y + s); c.lineTo(x - s * 0.28, y + s * 0.28); c.lineTo(x - s, y); c.lineTo(x - s * 0.28, y - s * 0.28); c.closePath(); c.fill();
}

/** Bulb flickering, ✦ sparks rising. */
const brainstorm: StationGlyph = (c, t, lit, anim) => {
  const f = anim ? 0.6 + 0.4 * Math.abs(Math.sin(t * 3.1) * Math.sin(t * 1.7 + 1)) : lit ? 0.8 : 0;
  if (lit) {
    const g = c.createRadialGradient?.(0, 4, 2, 0, 4, 34);
    if (g) { g.addColorStop(0, `rgba(255,214,102,${0.5 * f})`); g.addColorStop(1, 'rgba(255,214,102,0)'); c.fillStyle = g; c.beginPath(); c.arc(0, 4, 34, 0, Math.PI * 2); c.fill(); }
  }
  c.beginPath(); c.arc(0, 4, 14, Math.PI * 0.75, Math.PI * 2.25); c.lineTo(5.5, 23); c.lineTo(-5.5, 23); c.closePath();
  c.fillStyle = lit ? `rgba(255,214,102,${0.45 + 0.55 * f})` : C.dim2; c.fill(); c.lineWidth = 2; c.strokeStyle = C.ink; c.stroke();
  if (lit) { c.beginPath(); c.moveTo(-5, 10); c.lineTo(-2.5, 4); c.lineTo(0, 10); c.lineTo(2.5, 4); c.lineTo(5, 10); c.strokeStyle = '#fff7d6'; c.lineWidth = 1.6; c.stroke(); }
  for (let i = 0; i < 3; i++) { rr(c, -6.5, 24 + i * 4, 13, 3, 1.5); c.fillStyle = lit ? '#8fa0c4' : C.dim2; c.fill(); }
  if (!anim) return;
  c.fillStyle = '#FFE08A';
  for (let i = 0; i < 5; i++) {
    const p = (t * 0.55 + i / 5) % 1;
    c.globalAlpha = Math.sin(p * Math.PI); spark(c, (i - 2) * 14 + Math.sin(p * 6 + i) * 3, 6 - p * 26, 2 + 3 * (1 - p));
  }
  c.globalAlpha = 1;
};

/** Checklist: a pencil writes each row, ✓ when done, loops. */
const plan: StationGlyph = (c, t, lit, anim) => {
  rr(c, -28, -17, 56, 58, 5); c.fillStyle = lit ? '#2b3858' : '#1d2538'; c.fill(); c.lineWidth = 2; c.strokeStyle = col(lit, '#F9A8D4'); c.stroke();
  rr(c, -10, -21, 20, 8, 3); c.fillStyle = col(lit, '#8fa0c4'); c.fill();
  const p = anim ? (t % 3.2) / 3.2 : 0.62;
  [-3, 11, 25].forEach((y, i) => {
    const k = clamp(p * 4 - i);
    rr(c, -21, y - 4, 8, 8, 2); c.lineWidth = 1.6; c.strokeStyle = col(lit, '#8fa0c4'); c.stroke();
    if (k >= 1) { c.beginPath(); c.moveTo(-19.5, y); c.lineTo(-17.5, y + 2.5); c.lineTo(-14, y - 3); c.strokeStyle = col(lit, '#4ADE80'); c.lineWidth = 2.2; c.stroke(); }
    if (k > 0) { c.beginPath(); c.moveTo(-8, y); c.lineTo(-8 + 28 * k, y); c.lineCap = 'round'; c.lineWidth = 3; c.strokeStyle = col(lit, '#cbd5e1'); c.stroke(); c.lineCap = 'butt'; }
    if (anim && k > 0 && k < 1) {
      c.save(); c.translate(-8 + 28 * k, y); c.rotate(-0.7);
      c.fillStyle = '#FBBF24'; c.fillRect(0, -2.5, 14, 5); c.fillStyle = '#f5d0a9'; c.beginPath(); c.moveTo(0, -2.5); c.lineTo(-5, 0); c.lineTo(0, 2.5); c.fill();
      c.fillStyle = '#F472B6'; c.fillRect(14, -2.5, 3, 5); c.restore();
    }
  });
};

/** Blade drops, the plan block splits into ◆ tasks. */
const cut: StationGlyph = (c, t, lit, anim) => {
  const p = anim ? (t % 1.8) / 1.8 : 0.1;
  rr(c, -34, 33, 68, 6, 2); c.fillStyle = C.dim2; c.fill();
  const sep = clamp((p - 0.36) / 0.25);
  if (sep <= 0) { rr(c, -16, 5, 32, 28, 3); c.fillStyle = col(lit, ROOT[0]); c.fill(); c.lineWidth = 2; c.strokeStyle = C.ink; c.stroke(); }
  else {
    c.globalAlpha = 1 - clamp((p - 0.85) / 0.15);
    for (const s of [-1, 1]) {
      if (sep < 0.6) rr(c, s < 0 ? -16 - sep * 10 : 1 + sep * 10, 5, 15, 28, 3);
      else diamondPath(c, s * (10 + sep * 9), 19, 9);
      c.fillStyle = col(lit, ROOT[0]); c.fill(); c.lineWidth = 2; c.strokeStyle = C.ink; c.stroke();
    }
    c.globalAlpha = 1;
  }
  const yb = p < 0.12 ? -2 : p < 0.36 ? lerp(-2, 33, (p - 0.12) / 0.24) : p < 0.5 ? 33 : p < 0.85 ? lerp(33, -2, (p - 0.5) / 0.35) : -2;
  c.beginPath(); c.moveTo(-4, -18); c.lineTo(4, -18); c.lineTo(4, yb - 7); c.lineTo(0, yb); c.lineTo(-4, yb - 7); c.closePath();
  c.fillStyle = col(lit, '#e2e8f0'); c.fill();
  rr(c, -13, -21, 26, 6, 2); c.fillStyle = col(lit, '#8fa0c4'); c.fill();
  if (anim && p > 0.33 && p < 0.45) {
    const k = (p - 0.33) / 0.12;
    c.strokeStyle = '#FFE08A'; c.lineWidth = 1.6; c.globalAlpha = 1 - k;
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI + (i / 4) * Math.PI, r0 = 4 + k * 6, r1 = r0 + 5;
      c.beginPath(); c.moveTo(Math.cos(a) * r0, 31 + Math.sin(a) * r0 * 0.6); c.lineTo(Math.cos(a) * r1, 31 + Math.sin(a) * r1 * 0.6); c.stroke();
    }
    c.globalAlpha = 1;
  }
};

/** Code window: lines scroll up, cursor blinks. */
const implement: StationGlyph = (c, t, lit, anim) => {
  rr(c, -36, -19, 72, 60, 6); c.fillStyle = '#121927'; c.fill(); c.lineWidth = 2; c.strokeStyle = col(lit, '#60A5FA'); c.stroke();
  ['#F87171', '#FBBF24', '#4ADE80'].forEach((d, i) => { c.beginPath(); c.arc(-29 + i * 6, -13, 2, 0, Math.PI * 2); c.fillStyle = lit ? d : C.dim2; c.fill(); });
  c.save(); rr(c, -34, -8, 68, 47, 3); c.clip();
  const step = 10, tt = anim ? t * 13 : 4, off = tt % step, base = Math.floor(tt / step);
  const W = [36, 24, 44, 18, 32, 40, 22, 30, 38], IND = [0, 7, 14, 7, 0, 7, 14, 7], CC = ['#60A5FA', '#C084FC', '#4ADE80', '#F472B6'];
  let lastX = 0, lastY = 0;
  for (let i = 0; i < 6; i++) {
    const idx = i + base, y = -3 + i * step - off, w = W[idx % W.length], x = -28 + IND[idx % IND.length];
    rr(c, x, y, w, 4, 2); c.fillStyle = lit ? CC[idx % CC.length] : C.dim; c.fill();
    if (i === 4) { lastX = x + w + 3; lastY = y; }
  }
  if (anim && Math.floor(t * 2.5) % 2 === 0) { c.fillStyle = '#e2e8f0'; c.fillRect(lastX, lastY - 1, 5, 6); }
  c.restore();
  c.font = `700 9px ${FONT}`; c.fillStyle = col(lit, '#60A5FA'); c.textAlign = 'right'; c.textBaseline = 'alphabetic'; c.fillText('</>', 32, -10);
};

/** Magnifier sweeps the code; the line under it lights up. */
const review: StationGlyph = (c, t, lit, anim) => {
  const rows = [-6, 4, 14, 24, 34], W = [44, 30, 50, 26, 38];
  const lx = anim ? Math.sin(t * 1.6) * 15 : 6, ly = anim ? 14 + Math.sin(t * 0.9) * 17 : 14;
  const hot = rows.reduce((b, y, i) => (Math.abs(y - ly) < Math.abs(rows[b] - ly) ? i : b), 0);
  rows.forEach((y, i) => { rr(c, -30, y - 2, W[i], 4, 2); c.fillStyle = !lit ? C.dim2 : i === hot ? '#FFB020' : '#4a5a80'; c.fill(); });
  c.beginPath(); c.arc(lx, ly, 12, 0, Math.PI * 2); c.fillStyle = lit ? 'rgba(96,165,250,.18)' : 'rgba(70,83,111,.15)'; c.fill();
  c.lineWidth = 3; c.strokeStyle = col(lit, '#dfe6f5'); c.stroke();
  c.beginPath(); c.moveTo(lx + 9, ly + 9); c.lineTo(lx + 19, ly + 19); c.lineWidth = 6; c.lineCap = 'round'; c.strokeStyle = col(lit, '#8fa0c4'); c.stroke(); c.lineCap = 'butt';
};

/** Combination wrench: open jaw on the bolt (pivot), tapered handle, ring end. */
function wrench(c: Ctx, lit: boolean) {
  const metal = col(lit, '#dfe6f5'), edge = lit ? '#8fa0c4' : C.dim2;
  c.beginPath(); c.moveTo(6, -4.5); c.lineTo(40, -3.2); c.lineTo(40, 3.2); c.lineTo(6, 4.5); c.closePath();
  c.fillStyle = metal; c.fill(); c.lineWidth = 1.2; c.strokeStyle = edge; c.stroke();
  c.beginPath(); c.arc(42, 0, 6.5, 0, Math.PI * 2); c.fillStyle = metal; c.fill(); c.stroke();
  c.beginPath(); c.arc(42, 0, 3, 0, Math.PI * 2); c.fillStyle = C.panel; c.fill();
  c.beginPath(); c.arc(0, 0, 10.5, 0, Math.PI * 2); c.fillStyle = metal; c.fill(); c.stroke();
  c.beginPath(); c.moveTo(-12, -4.2); c.lineTo(-1, -4.2); c.arc(-1, 0, 4.2, -Math.PI / 2, Math.PI / 2); c.lineTo(-12, 4.2); c.closePath();
  c.fillStyle = C.panel; c.fill();
  rr(c, 12, -1.2, 22, 2.4, 1.2); c.fillStyle = edge; c.fill();
}
/** The wrench swings ±25° tightening a bolt, sparks fly. */
const fix: StationGlyph = (c, t, lit, anim) => {
  const bx = -14, by = 4;
  rr(c, -36, by + 8, 44, 8, 2); c.fillStyle = C.dim2; c.fill();
  const ang = -Math.PI * 0.18 + (anim ? Math.sin(t * 4.5) * 0.42 : 0.1);
  c.save(); c.translate(bx, by); c.rotate(ang * 0.5);
  c.beginPath(); for (let i = 0; i < 6; i++) { const a = (Math.PI / 3) * i; c.lineTo(Math.cos(a) * 4.6, Math.sin(a) * 4.6); } c.closePath();
  c.fillStyle = col(lit, '#FBBF24'); c.fill(); c.restore();
  c.save(); c.translate(bx, by); c.rotate(ang); c.translate(-1, 0); wrench(c, lit); c.restore();
  if (!anim) return;
  for (let i = 0; i < 5; i++) {
    const p = (t * 1.7 + i / 5) % 1, a = -2.6 + i * 0.45, r = 8 + p * 16;
    c.globalAlpha = 1 - p; c.fillStyle = i % 2 ? '#FFB020' : '#FDE68A';
    c.beginPath(); c.arc(bx + Math.cos(a) * r, by + Math.sin(a) * r, 1.8, 0, Math.PI * 2); c.fill();
  }
  c.globalAlpha = 1;
};

/** Task pieces slide in and click together; the bar is the plan's done/total. */
const assemble: StationGlyph = (c, t, lit, anim, progress = 0) => {
  const p = anim ? (t % 3) / 3 : 0.8, S = 16, gap = 2;
  const cells = [[-S - gap / 2, -7], [gap / 2, -7], [-S - gap / 2, -7 + S + gap], [gap / 2, -7 + S + gap]];
  const from = [[-22, -10], [22, -10], [-22, 10], [22, 10]];
  cells.forEach(([x, y], i) => {
    const k = clamp((p - i * 0.17) / 0.15);
    c.setLineDash([3, 3]); rr(c, x, y, S, S, 3); c.lineWidth = 1.2; c.strokeStyle = C.dim; c.stroke(); c.setLineDash([]);
    if (k <= 0) return;
    const e = easeOut(k);
    c.globalAlpha = anim ? e : 1;
    rr(c, x + from[i][0] * (1 - e), y + from[i][1] * (1 - e), S, S, 3); c.fillStyle = col(lit, ROOT[i]); c.fill(); c.lineWidth = 2; c.strokeStyle = C.ink; c.stroke();
    c.globalAlpha = 1;
  });
  if (anim && p > 0.75 && p < 0.92) {
    const g = Math.sin(((p - 0.75) / 0.17) * Math.PI);
    rr(c, -S - gap / 2 - 2, -9, 2 * S + gap + 4, 2 * S + gap + 4, 5); c.strokeStyle = `rgba(74,222,128,${g})`; c.lineWidth = 2; c.stroke();
  }
  rr(c, -30, 34, 60, 5, 2.5); c.fillStyle = C.dim2; c.fill();
  if (progress > 0) { rr(c, -30, 34, 60 * clamp(progress), 5, 2.5); c.fillStyle = col(lit, '#4ADE80'); c.fill(); }
};

function shieldPath(c: Ctx) {
  c.beginPath(); c.moveTo(0, -18); c.lineTo(22, -11); c.lineTo(20, 13); c.quadraticCurveTo(14, 31, 0, 40); c.quadraticCurveTo(-14, 31, -20, 13); c.lineTo(-22, -11); c.closePath();
}
/** A scan line sweeps down the shield, then a ✓ is stamped. */
const final: StationGlyph = (c, t, lit, anim) => {
  const p = anim ? (t % 2.6) / 2.6 : 0.95;
  shieldPath(c); c.fillStyle = lit ? '#1f2c46' : '#1a2133'; c.fill(); c.lineWidth = 2.5; c.strokeStyle = col(lit, '#4ADE80'); c.stroke();
  if (anim && p < 0.7) {
    const y = -18 + (p / 0.7) * 58;
    c.save(); shieldPath(c); c.clip();
    c.fillStyle = 'rgba(74,222,128,.25)'; c.fillRect(-24, y - 12, 48, 12);
    c.fillStyle = '#4ADE80'; c.fillRect(-24, y - 1, 48, 2); c.restore();
    return;
  }
  const k = anim ? clamp((p - 0.7) / 0.12) : 1, s = anim ? (1 + 0.35 * Math.sin(k * Math.PI)) * k : 1;
  c.save(); c.translate(0, 10); c.scale(s, s);
  c.beginPath(); c.moveTo(-9, 0); c.lineTo(-3, 7); c.lineTo(10, -8); c.lineWidth = 5; c.lineCap = 'round'; c.lineJoin = 'round'; c.strokeStyle = col(lit, '#4ADE80'); c.stroke();
  c.restore();
};

/** The work gets packed: flaps fold shut, tape seals the box, a ✓ badge is stamped. */
const finish: StationGlyph = (c, t, lit, anim) => {
  const p = anim ? (t % 3) / 3 : 0.9;
  const shut = clamp(p / 0.3), tape = clamp((p - 0.32) / 0.2), badge = clamp((p - 0.56) / 0.12);
  const kraft = col(lit, '#D4A373'), dark = col(lit, '#A97A4C');
  for (const [hx, dir] of [[-22, 1], [22, -1]]) {
    c.save(); c.translate(hx, 4); c.rotate(dir * lerp(-2.1, 0, easeOut(shut)));
    rr(c, dir > 0 ? 0 : -22, -3, 22, 6, 1.5); c.fillStyle = dark; c.fill(); c.lineWidth = 1.5; c.strokeStyle = C.ink; c.stroke();
    c.restore();
  }
  rr(c, -22, 4, 44, 34, 3); c.fillStyle = kraft; c.fill(); c.lineWidth = 2; c.strokeStyle = C.ink; c.stroke();
  c.fillStyle = dark; c.fillRect(-16, 26, 12, 2); c.fillRect(-16, 30, 8, 2);
  if (tape > 0) { c.fillStyle = lit ? 'rgba(241,245,249,.85)' : '#55627e'; c.fillRect(-4, 2, 8, 2 + 20 * tape); }
  if (badge > 0) {
    const s = anim ? easeOut(badge) * (1 + 0.3 * Math.sin(badge * Math.PI)) : 1;
    c.save(); c.translate(16, 33); c.scale(s, s);
    c.beginPath(); c.arc(0, 0, 9, 0, Math.PI * 2); c.fillStyle = col(lit, '#4ADE80'); c.fill(); c.lineWidth = 2; c.strokeStyle = C.ink; c.stroke();
    c.beginPath(); c.moveTo(-4, 0); c.lineTo(-1, 3.5); c.lineTo(4.5, -3.5); c.lineWidth = 2.4; c.lineCap = 'round'; c.lineJoin = 'round'; c.strokeStyle = C.ink; c.stroke();
    c.restore();
  }
};

/** By machine key without the `ln-` prefix. */
export const STATION_GLYPHS: Record<string, StationGlyph> = { brainstorm, plan, cut, implement, review, fix, assemble, final, finish };

/** Orchestration card glyph (local −28..28): a pulsing core, three subagent satellites orbiting, a ripple per beat. */
export function orchestrationGlyph(c: Ctx, t: number, lit: boolean, anim: boolean) {
  c.setLineDash([2, 3]); c.beginPath(); c.arc(0, 0, 17, 0, Math.PI * 2); c.lineWidth = 1; c.strokeStyle = lit ? '#4a5a80' : C.dim2; c.stroke(); c.setLineDash([]);
  if (anim) {
    const q = (t * 0.9) % 1;
    c.beginPath(); c.arc(0, 0, 8 + q * 14, 0, Math.PI * 2); c.strokeStyle = `rgba(245,196,81,${1 - q})`; c.lineWidth = 1.5; c.stroke();
  }
  diamondPath(c, 0, 0, 7 * (anim ? 1 + 0.1 * Math.sin(t * 4) : 1)); c.fillStyle = lit ? C.hub : C.dim; c.fill(); c.lineWidth = 2; c.strokeStyle = C.ink; c.stroke();
  ['#60A5FA', '#C084FC', '#4ADE80'].forEach((cc, i) => {
    const a = (anim ? t * 1.4 : 0.5) + (i * Math.PI * 2) / 3;
    c.beginPath(); c.arc(Math.cos(a) * 17, Math.sin(a) * 17, 3.5, 0, Math.PI * 2); c.fillStyle = lit ? cc : C.dim; c.fill();
  });
}

/** An upright rocket centred on (x, y), nose up; `s` = half its height; `flame` 0..1; `stroke` outlines the body. */
export function rocketGlyph(c: Ctx, x: number, y: number, s: number, color: string, flame: number, stroke: string = C.ink) {
  c.save(); c.translate(x, y);
  if (flame > 0) {
    const L = s * (0.35 + 0.65 * flame);
    const g = c.createLinearGradient?.(0, s * 0.5, 0, s * 0.5 + L);
    if (g) { g.addColorStop(0, '#FDE68A'); g.addColorStop(0.5, '#FB923C'); g.addColorStop(1, 'rgba(249,115,22,0)'); c.fillStyle = g; } else c.fillStyle = '#FB923C';
    c.beginPath(); c.moveTo(-s * 0.2, s * 0.48); c.quadraticCurveTo(0, s * 0.5 + L * 1.2, s * 0.2, s * 0.48); c.fill();
  }
  for (const d of [-1, 1]) {
    c.beginPath(); c.moveTo(d * s * 0.36, -s * 0.05); c.lineTo(d * s * 0.72, s * 0.5); c.lineTo(d * s * 0.3, s * 0.38); c.closePath();
    c.fillStyle = color; c.fill(); c.lineWidth = 1.4; c.strokeStyle = C.ink; c.stroke();
  }
  c.beginPath(); c.moveTo(0, -s); c.quadraticCurveTo(s * 0.58, -s * 0.5, s * 0.36, s * 0.38); c.lineTo(-s * 0.36, s * 0.38); c.quadraticCurveTo(-s * 0.58, -s * 0.5, 0, -s); c.closePath();
  c.fillStyle = '#e8edf5'; c.fill();
  c.save(); c.clip(); c.fillStyle = color; c.fillRect(-s, -s, 2 * s, s * 0.5); c.restore();
  c.lineWidth = stroke === C.ink ? 1.6 : 2.5; c.strokeStyle = stroke; c.stroke();
  c.beginPath(); c.arc(0, -s * 0.12, s * 0.17, 0, Math.PI * 2); c.fillStyle = '#60A5FA'; c.fill(); c.lineWidth = 1.4; c.strokeStyle = C.ink; c.stroke();
  rr(c, -s * 0.2, s * 0.36, s * 0.4, s * 0.14, 1); c.fillStyle = '#8fa0c4'; c.fill();
  c.restore();
}

/** Launch pad + gantry under a docked rocket whose base sits at (x, padY); smoke puffs at the base while `anim`. */
export function launchPad(c: Ctx, x: number, padY: number, s: number, t: number, anim: boolean, seed: number) {
  rr(c, x - s * 0.7, padY, s * 1.4, s * 0.2, 2); c.fillStyle = '#3a4660'; c.fill();
  const gx = x + s * 0.8;
  c.strokeStyle = '#4a5a80'; c.lineWidth = 1.5; c.beginPath();
  c.moveTo(gx, padY); c.lineTo(gx, padY - s * 2.1);
  c.moveTo(gx, padY - s * 1.4); c.lineTo(gx - s * 0.33, padY - s * 1.4);
  c.moveTo(gx, padY - s * 0.75); c.lineTo(gx - s * 0.33, padY - s * 0.75);
  c.stroke();
  if (!anim) return;
  for (let j = 0; j < 4; j++) {
    const p = (t * 0.9 + j / 4 + seed * 0.3) % 1, d = j % 2 ? 1 : -1;
    c.beginPath(); c.arc(x + d * (s * 0.17 + p * s * 0.55), padY - 2 - p * 5, 2 + p * s * 0.19, 0, Math.PI * 2);
    c.fillStyle = `rgba(203,213,225,${(1 - p) * 0.45})`; c.fill();
  }
}
