import type { StagePhase } from '@af/shared';
import { BELT_COLOR, sampleByArcLength } from './belt.ts';
import { screenToWorld, worldToScreen, type Camera, type Viewport } from './camera.ts';
import { BADGE_R, WAIT_UNIT_R, badgeCenterScreen, screenRect, waitCenterScreen } from './hit.ts';
/** Machine spacing on the line (world units). */
const MACH = { gap: 170 };
import { STATION_GLYPHS, launchPad, orchestrationGlyph, rocketGlyph } from './station-glyphs.ts';
import type { Baton, Belt, PhaseBand, Scene, SceneNode, Tone, UnitShape } from './types.ts';

/** Palette ported from docs/mockups/shapez-3-tier.html (yellow = needs you, green = done, blue = running, grey = idle). */
export const TONE_COLOR: Record<Tone, string> = { ask: '#FFB020', wait: '#A78BFA', done: '#4ADE80', run: '#60A5FA', idle: '#3a4660', error: '#F87171' };
export const PHASE_COLOR: Record<StagePhase, string> = { 'pre-inception': '#C084FC', inception: '#F9A8D4', construction: '#60A5FA', uat: '#4ADE80' };
/** Phase colours plus the v1 lifecycle bands (discovery/ready/in-progress/verify) that
 * replace phase bands inside a continuous-delivery zone's slice tier. */
export const BAND_COLOR: Record<string, string> = {
  ...PHASE_COLOR, discovery: '#C084FC', ready: '#F9A8D4', 'in-progress': '#60A5FA', verify: '#4ADE80',
  'ln-idea': '#C084FC', 'ln-plan': '#F9A8D4', 'ln-build': '#60A5FA', 'ln-check': '#4ADE80', 'ln-ship': '#F5C451',
};
const C = {
  bg: '#0f1420', grid: '#18202f', panel: '#222c43', panel2: '#26314b',
  zone: 'rgba(28,38,60,.45)', zoneLine: '#2a3550', hub: '#F5C451', text: '#dfe6f5', muted: '#7b89a8', ink: '#0e1320',
};
const FONT = '"Chakra Petch", "Be Vietnam Pro", sans-serif';
const BODY = '"Be Vietnam Pro", sans-serif';

/** `still`: prefers-reduced-motion — the 👋 awaiting badge doesn't pulse, workflow glyphs and batons stand still. */
export interface DrawOpts { t: number; dpr: number; selectedId: string | null; icon?: (key: string) => CanvasImageSource | null; still?: boolean }
type Ctx = CanvasRenderingContext2D;

function rr(c: Ctx, x: number, y: number, w: number, h: number, r: number | number[]) { c.beginPath(); c.roundRect(x, y, w, h, r); }

function txt(c: Ctx, s: string, x: number, y: number, font: string, color: string, align: CanvasTextAlign = 'left', base: CanvasTextBaseline = 'alphabetic') {
  c.font = font; c.fillStyle = color; c.textAlign = align; c.textBaseline = base; c.fillText(s, x, y);
}

function fit(c: Ctx, s: string, maxW: number): string {
  if (c.measureText(s).width <= maxW) return s;
  while (s.length && c.measureText(s + '…').width > maxW) s = s.slice(0, -1);
  return s + '…';
}

/**
 * Break `s` into two lines that both fit within `maxW`, choosing the word
 * split that best balances the lines. If no split fits, both lines get
 * ellipsized so nothing overflows.
 */
function wrap2(c: Ctx, s: string, maxW: number): [string, string] {
  if (c.measureText(s).width <= maxW) return [s, ''];
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length < 2) return [fit(c, s, maxW), ''];
  let best: [string, string] | null = null;
  let bestScore = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    const wa = c.measureText(a).width, wb = c.measureText(b).width;
    if (wa > maxW || wb > maxW) continue;
    // Prefer the split with the smallest longer-line width (least overflow risk).
    const score = Math.max(wa, wb);
    if (score < bestScore) { bestScore = score; best = [a, b]; }
  }
  return best ?? [fit(c, words[0], maxW), fit(c, words.slice(1).join(' '), maxW)];
}

export function shape(c: Ctx, kind: UnitShape, x: number, y: number, r: number, fill: string | null, stroke: string | null, lw = 2) {
  c.beginPath();
  if (kind === 'circle') c.arc(x, y, r, 0, Math.PI * 2);
  else if (kind === 'square') c.rect(x - r * 0.85, y - r * 0.85, r * 1.7, r * 1.7);
  else if (kind === 'diamond') { c.moveTo(x, y - r * 1.15); c.lineTo(x + r * 1.15, y); c.lineTo(x, y + r * 1.15); c.lineTo(x - r * 1.15, y); c.closePath(); }
  else if (kind === 'triangle') { c.moveTo(x, y - r * 1.1); c.lineTo(x + r * 1.05, y + r * 0.8); c.lineTo(x - r * 1.05, y + r * 0.8); c.closePath(); }
  else if (kind === 'hex') { for (let i = 0; i < 6; i++) { const a = (Math.PI / 3) * i + Math.PI / 6; if (i) c.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); else c.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r); } c.closePath(); }
  else { for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (Math.PI / 5) * i, rad = i % 2 ? r * 0.5 : r * 1.15; if (i) c.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad); else c.moveTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad); } c.closePath(); }
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = lw; c.stroke(); }
}

function gear(c: Ctx, x: number, y: number, r: number, rot: number, col: string) {
  c.save(); c.translate(x, y); c.rotate(rot); c.fillStyle = col;
  for (let i = 0; i < 8; i++) { c.rotate(Math.PI / 4); c.fillRect(-2.5, -r - 3, 5, 6); }
  c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2); c.fill();
  c.fillStyle = '#222c43'; c.beginPath(); c.arc(0, 0, r * 0.4, 0, Math.PI * 2); c.fill();
  c.restore();
}

/** Band + moving white dots (reference "flow" look). Tone colours the band; idle dots stand still. */
function belt(c: Ctx, b: Belt, t: number, z: number) {
  const { points: pts, width: w, tone } = b;
  if (pts.length < 2) return;
  // save/restore: belt() is the only place touching lineCap (round, for the
  // band ends), so without this the cap leaks into every dashed border drawn
  // afterwards this frame (and next, since it's never reset elsewhere).
  c.save();
  c.lineJoin = 'round'; c.lineCap = 'round'; c.lineWidth = w;
  const col = BELT_COLOR[tone];
  if (b.fade === 'end') {
    const [x0, y0] = pts[0], [x1, y1] = pts[pts.length - 1];
    const g = c.createLinearGradient?.(x0, y0, x1, y1);
    if (g) {
      g.addColorStop(0, col + (tone === 'idle' ? 'ff' : '66'));
      g.addColorStop(1, col + '26');
      c.strokeStyle = g;
    } else {
      c.strokeStyle = tone === 'idle' ? col : col + '66';
    }
  } else {
    c.strokeStyle = tone === 'idle' ? col : col + '66';
  }
  c.beginPath(); pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.stroke();
  if (w * z < 6) { c.restore(); return; }
  const spacing = Math.max(14, w * 0.9);
  const offset = tone === 'idle' ? 0 : (t * 40) % spacing;
  const r = Math.max(2, w * 0.09);
  c.fillStyle = tone === 'idle' ? '#44557a' : '#ffffff';
  if (tone !== 'idle') { c.shadowColor = col; c.shadowBlur = 6; }
  for (const [x, y] of sampleByArcLength(pts, spacing, offset)) { c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill(); }
  c.restore();
}

function qBubble(c: Ctx, x: number, y: number, t: number, count: number) {
  const s = 1 + Math.sin(t * 6) * 0.07;
  c.save(); c.translate(x, y); c.scale(s, s);
  c.fillStyle = 'rgba(255,176,32,.28)'; c.beginPath(); c.arc(0, 0, BADGE_R + 8 + Math.sin(t * 3) * 2.5, 0, Math.PI * 2); c.fill();
  c.fillStyle = '#FFB020'; c.beginPath(); c.moveTo(-5, 9); c.lineTo(0, 19); c.lineTo(5, 9); c.fill();
  c.beginPath(); c.arc(0, 0, BADGE_R, 0, Math.PI * 2); c.fill(); c.lineWidth = 2.5; c.strokeStyle = '#fff'; c.stroke();
  txt(c, '?', 0, 1, `800 17px ${BODY}`, '#1a1205', 'center', 'middle');
  c.restore();
  if (count > 1) {
    c.beginPath(); c.arc(x + 16, y - 12, 9, 0, Math.PI * 2); c.fillStyle = '#fff'; c.fill();
    txt(c, String(count), x + 16, y - 11, `800 11px ${BODY}`, '#1a1205', 'center', 'middle');
  }
}

/** Workflow baton: dashed curve from Orchestration down to the machine at work, a ◆ running along it, an arrow head. */
function baton(c: Ctx, b: Baton, t: number, still: boolean) {
  const [ax, ay] = b.from, [bx, by] = b.to;
  const c1: [number, number] = [ax, ay + (by - ay) * 0.5], c2: [number, number] = [bx, by - (by - ay) * 0.5];
  const col = b.tone === 'wait' ? TONE_COLOR.wait : C.hub;
  const moving = b.tone === 'run' && !still;
  c.save();
  c.beginPath(); c.moveTo(ax, ay); c.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], bx, by);
  c.setLineDash([14, 12]); c.lineDashOffset = moving ? -t * 50 : 0; c.lineWidth = 4; c.strokeStyle = col + 'aa'; c.stroke(); c.setLineDash([]); c.lineDashOffset = 0;
  if (moving) {
    const q = (t * 0.7) % 1, u = 1 - q;
    const px = u * u * u * ax + 3 * u * u * q * c1[0] + 3 * u * q * q * c2[0] + q * q * q * bx;
    const py = u * u * u * ay + 3 * u * u * q * c1[1] + 3 * u * q * q * c2[1] + q * q * q * by;
    c.shadowColor = col; c.shadowBlur = 14; shape(c, 'diamond', px, py, 8, col, null); c.shadowBlur = 0;
  }
  c.beginPath(); c.moveTo(bx - 10, by - 14); c.lineTo(bx, by); c.lineTo(bx + 10, by - 14); c.lineWidth = 4; c.strokeStyle = col; c.stroke();
  c.restore();
}

function drawGrid(c: Ctx, cam: Camera, vp: Viewport) {
  const [ax, ay] = screenToWorld(cam, vp, 0, 0);
  const [bx, by] = screenToWorld(cam, vp, vp.w, vp.h);
  const st = cam.z < 0.45 ? 200 : 50;
  c.strokeStyle = C.grid; c.lineWidth = 1 / cam.z;
  c.beginPath();
  for (let x = Math.floor(ax / st) * st; x <= bx; x += st) { c.moveTo(x, ay); c.lineTo(x, by); }
  for (let y = Math.floor(ay / st) * st; y <= by; y += st) { c.moveTo(ax, y); c.lineTo(bx, y); }
  c.stroke();
}

function drawBand(c: Ctx, b: PhaseBand) {
  rr(c, b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0, 22);
  c.fillStyle = BAND_COLOR[b.phase] + (b.active ? '2a' : '12'); c.fill();
  c.setLineDash([16, 12]); c.lineWidth = 2; c.strokeStyle = BAND_COLOR[b.phase] + '55'; c.stroke(); c.setLineDash([]);
}

function link(c: Ctx, a: SceneNode, b: SceneNode) {
  c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.strokeStyle = '#2d3a55'; c.lineWidth = 4; c.stroke();
}

const toneStroke = (n: SceneNode, t: number): string =>
  n.tone === 'ask' ? (Math.sin(t * 8) > 0 ? '#FFB020' : '#7a5410') : TONE_COLOR[n.tone];

/** 👋 wave cycle: two swings of ±18° over WAVE_ON s, then still until WAVE_PERIOD s (repeats). */
const WAVE_ON = 0.9, WAVE_PERIOD = 2.5, WAVE_MAX = (18 * Math.PI) / 180;
/** The hand's rotation (radians) at time `t` (s): 0 while resting. */
export function waveAngle(t: number): number {
  const p = ((t % WAVE_PERIOD) + WAVE_PERIOD) % WAVE_PERIOD;
  return p >= WAVE_ON ? 0 : WAVE_MAX * Math.sin((p / WAVE_ON) * 4 * Math.PI);
}

/**
 * 👋 "waits for your reply" (not a ❓ question): a violet bubble with a waving hand at a machine's corner, a small one
 * on a unit. The bubble pulses gently (slower than the ❓) and the hand waves from its wrist, unless `still`.
 */
function waitBubble(c: Ctx, x: number, y: number, t: number, still: boolean, small: boolean) {
  const r = small ? WAIT_UNIT_R : BADGE_R;
  const p = still ? 0 : Math.sin(t * 2.4);
  c.save(); c.translate(x, y);
  if (!small) {
    c.fillStyle = `rgba(167,139,250,${0.22 + p * 0.1})`; c.beginPath(); c.arc(0, 0, r + 7 + p * 2.5, 0, Math.PI * 2); c.fill();
    c.fillStyle = TONE_COLOR.wait; c.beginPath(); c.moveTo(-5, 9); c.lineTo(0, 19); c.lineTo(5, 9); c.fill();
  }
  c.fillStyle = TONE_COLOR.wait; c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2); c.fill();
  c.lineWidth = small ? 1.5 : 2.5; c.strokeStyle = '#fff'; c.stroke();
  // Rotate around the wrist (the glyph's lower-left), so the hand swings like a wave.
  const a = still ? 0 : waveAngle(t);
  const wx = small ? -3 : -4.5, wy = small ? 4 : 6;
  if (a) { c.translate(wx, wy); c.rotate(a); c.translate(-wx, -wy); }
  txt(c, '👋', 0, 1, `${small ? 10 : 15}px ${BODY}`, '#1a1205', 'center', 'middle');
  c.restore();
}

function drawNode(c: Ctx, n: SceneNode, t: number, z: number, icon: DrawOpts['icon'], still = false) {
  const x0 = n.x - n.w / 2, y0 = n.y - n.h / 2;
  switch (n.kind) {
    case 'hub': {
      rr(c, x0, y0, n.w, n.h, 30); c.fillStyle = '#212c45'; c.fill(); c.lineWidth = 8; c.strokeStyle = C.hub; c.stroke();
      rr(c, x0 + 30, y0 + 30, n.w - 60, n.h - 60, 20); c.lineWidth = 3; c.strokeStyle = 'rgba(245,196,81,.35)'; c.stroke();
      const img = n.icon && icon ? icon(n.icon) : null;
      const s = Math.min(n.w, n.h) * 0.42;
      if (img) c.drawImage(img, n.x - s / 2, n.y + 10, s, s);
      else { c.save(); c.translate(n.x, n.y + 10 + s / 2); c.rotate(t * 0.3); shape(c, 'diamond', 0, 0, 44, C.hub, null); c.restore(); }
      return;
    }
    case 'box': {
      rr(c, x0, y0, n.w, n.h, 18); c.fillStyle = C.panel; c.fill(); c.lineWidth = 3; c.strokeStyle = toneStroke(n, t); c.stroke();
      return;
    }
    case 'zone': {
      rr(c, x0, y0, n.w, n.h, 26); c.fillStyle = C.zone; c.fill();
      // Border is always dashed. Marching ants (offset animation) when the zone is
      // running WITHOUT a pending question; freeze at 0 when a question is waiting
      // so the ❓ reads as "stopped, needs you". Idle stays static.
      const isAsk = n.tone === 'ask';
      const isRun = n.tone === 'run';
      c.setLineDash([22, 14]);
      c.lineDashOffset = isRun && !isAsk ? -t * 40 : 0;
      c.lineWidth = 4;
      c.strokeStyle = isAsk
        ? `rgba(255,176,32,${0.55 + Math.sin(t * 5) * 0.25})`
        : isRun
        ? '#60A5FA'
        : C.zoneLine;
      c.stroke();
      c.setLineDash([]);
      c.lineDashOffset = 0;
      return;
    }
    case 'line': {
      // Slice line: outer panel + title zone (left, ~280px) + stage grid (top)
      // + belt strip (bottom). Title/sublabel rendered by drawLabel().
      rr(c, x0, y0, n.w, n.h, 14); c.fillStyle = C.panel; c.fill();
      c.lineWidth = 3; c.strokeStyle = n.tone === 'idle' ? '#2e3850' : toneStroke(n, t); c.stroke();
      const cells = n.strip ?? [];
      const bx0 = x0 + 300, bx1 = x0 + n.w - 30;
      const cellH = 66, cellTop = y0 + 30;
      const beltY = cellTop + cellH + 18;
      const step = cells.length ? (bx1 - bx0) / cells.length : 0;
      cells.forEach((cell, i) => {
        const cx = bx0 + i * step + 3;
        const cw = Math.max(20, step - 6);
        const isRun = cell.tone === 'run';
        const stroke = TONE_COLOR[cell.tone];
        const fill = cell.tone === 'idle' ? '#1a2133' : stroke + '33';
        // Pulsing highlight ring for running cell.
        if (isRun) {
          const pulse = 0.5 + Math.sin(t * 5) * 0.35;
          c.save(); c.shadowColor = stroke; c.shadowBlur = 8 * pulse;
          rr(c, cx, cellTop, cw, cellH, 8); c.fillStyle = fill; c.fill(); c.restore();
          c.setLineDash([8, 6]); c.lineDashOffset = -t * 28;
        } else {
          rr(c, cx, cellTop, cw, cellH, 8); c.fillStyle = fill; c.fill();
        }
        c.lineWidth = isRun ? 2.5 : 1.8; c.strokeStyle = stroke;
        rr(c, cx, cellTop, cw, cellH, 8); c.stroke();
        c.setLineDash([]); c.lineDashOffset = 0;
        // Stage code + name (name only if cell is wide enough)
        const label = cell.label || cell.code;
        const codeTxt = cell.code;
        const cxMid = cx + cw / 2;
        txt(c, codeTxt, cxMid, cellTop + 22, `700 13px ${FONT}`, C.text, 'center');
        const nm = label === codeTxt ? '' : label;
        if (nm) {
          c.font = `500 10px ${FONT}`;
          const [l1, l2] = wrap2(c, nm, cw - 6);
          const nameColor = cell.tone === 'idle' ? C.muted : stroke;
          txt(c, l1, cxMid, cellTop + 40, `500 10px ${FONT}`, nameColor, 'center');
          if (l2) txt(c, l2, cxMid, cellTop + 53, `500 10px ${FONT}`, nameColor, 'center');
        }
      });
      // Belt strip below the stage grid — green + animated when the slice is
      // running, muted grey when idle. Uses the same belt() renderer so the
      // dots match the Tier-1 conveyor style.
      belt(c, { points: [[bx0 - 10, beltY], [bx1 + 10, beltY]], tone: n.tone === 'ask' ? 'ask' : n.running ? 'run' : 'idle', width: 22 }, t, z);
      return;
    }
    case 'machine': {
      const k = Math.min(n.w / 110, n.h / 90);
      c.save(); c.translate(n.x, n.y); c.scale(k, k);
      rr(c, -55, -45, 110, 90, 10); c.fillStyle = C.panel; c.fill();
      c.lineWidth = 3; c.strokeStyle = toneStroke(n, t); c.stroke();
      rr(c, -55, -45, 110, 22, [10, 10, 0, 0]); c.fillStyle = (n.phase ? PHASE_COLOR[n.phase] : C.hub) + '26'; c.fill();
      // Workflow line machines draw their station's own glyph; map machines keep the gears.
      const glyph = n.key.startsWith('ln-') ? STATION_GLYPHS[n.key.slice(3)] : undefined;
      if (glyph) { glyph(c, t, n.tone !== 'idle', n.running && !still, n.progress); c.restore(); return; }
      const gc = n.tone === 'idle' ? '#3a4660' : '#8fa0c4';
      gear(c, -22, 10, 12, n.running ? t * 2.4 : 0, gc);
      gear(c, 16, 16, 8, n.running ? -t * 3.2 : 0, gc);
      c.restore();
      return;
    }
    case 'agent': {
      if (n.key === 'worker-main') { // workflow Orchestration: a machine-like card over the line
        const k = Math.min(n.w / 110, n.h / 90);
        c.save(); c.translate(n.x, n.y); c.scale(k, k);
        rr(c, -55, -45, 110, 90, 10); c.fillStyle = C.panel2; c.fill(); c.lineWidth = 3; c.strokeStyle = toneStroke(n, t); c.stroke();
        rr(c, -55, -45, 110, 22, [10, 10, 0, 0]); c.fillStyle = C.hub + '26'; c.fill();
        c.translate(0, 11); c.scale(1.4, 1.4); orchestrationGlyph(c, t, n.tone !== 'idle', n.running && !still);
        c.restore();
        return;
      }
      const isMain = n.select?.kind === 'agent' && n.select.ref === 'main';
      rr(c, x0, y0, n.w, n.h, 12); c.fillStyle = C.panel2; c.fill();
      c.lineWidth = 3; c.strokeStyle = toneStroke(n, t); c.stroke();
      c.save(); c.translate(n.x, n.y); c.rotate(n.running ? t * 0.6 : 0);
      shape(c, isMain ? 'diamond' : 'circle', 0, 0, Math.min(n.w, n.h) * 0.2, isMain ? C.hub : TONE_COLOR[n.tone], C.ink, 2);
      c.restore();
      return;
    }
    case 'unit': {
      if (n.shape === 'rocket') { drawRocketUnit(c, n, t, still); return; }
      if (n.moving) { c.save(); c.shadowColor = n.fill ?? TONE_COLOR.run; c.shadowBlur = 14; }
      shape(c, n.shape ?? 'circle', n.x, n.y, n.w / 2, n.fill ?? TONE_COLOR[n.tone], n.fill ? toneStroke(n, t) : C.ink, n.fill ? 3 : 2);
      if (n.moving) c.restore();
      if (n.tag) txt(c, n.tag, n.x, n.y + 1, `800 ${Math.round(n.w * 0.34)}px ${FONT}`, C.ink, 'center', 'middle');
      if (n.fixes) {
        const bx = n.x + n.w / 2 - 2, by = n.y - n.h / 2 + 2, br = Math.max(7, n.w * 0.22);
        c.beginPath(); c.arc(bx, by, br, 0, Math.PI * 2); c.fillStyle = TONE_COLOR.error; c.fill();
        txt(c, String(n.fixes), bx, by + 1, `800 ${Math.round(br * 1.2)}px ${BODY}`, '#fff', 'center', 'middle');
      }
      return;
    }
    case 'tray':
      rr(c, x0, y0, n.w, n.h, 10); c.fillStyle = '#151c2b'; c.fill();
      c.setLineDash([8, 6]); c.lineWidth = 3; c.strokeStyle = '#3a4660'; c.stroke(); c.setLineDash([]);
      return;
    case 'dock':
      if (n.key === 'line-dock') { // line dock: always a rect (its height grows with the grid)
        rr(c, x0, y0, n.w, n.h, 18); c.fillStyle = C.panel; c.fill();
        c.setLineDash([10, 8]); c.lineWidth = 3; c.strokeStyle = C.hub; c.stroke(); c.setLineDash([]);
        return;
      }
      c.beginPath(); c.arc(n.x, n.y, n.h / 2 - 8, 0, Math.PI * 2); c.fillStyle = '#1f2a40'; c.fill();
      c.setLineDash([10, 8]); c.lineWidth = 4; c.strokeStyle = '#2d3a55'; c.stroke(); c.setLineDash([]);
      return;
  }
}

/**
 * Workflow rocket: on its way (Final, Finish, flying to the dock) with a flame that roars while it moves; docked in
 * Ready to launch it stands on a pad, rumbles and smokes. The tag (REL / PR / CI) sits on a pill under it.
 */
function drawRocketUnit(c: Ctx, n: SceneNode, t: number, still: boolean) {
  const s = n.h * 0.6, anim = !still;
  const seed = [...n.key].reduce((h, ch) => h + ch.charCodeAt(0), 0) % 7;
  const stroke = n.tone === 'idle' || n.tone === 'done' ? C.ink : toneStroke(n, t);
  if (n.docked) {
    const padY = n.y + s * 0.5;
    launchPad(c, n.x, padY, s, t, anim, seed);
    const jx = anim ? Math.sin(t * 41 + seed * 3) * 0.7 : 0, jy = anim ? Math.sin(t * 37 + seed) * 0.4 : 0;
    rocketGlyph(c, n.x + jx, n.y + jy, s, n.fill ?? TONE_COLOR.done, anim ? 0.35 + 0.25 * Math.abs(Math.sin(t * 15 + seed * 2.1)) : 0.3, stroke);
  } else {
    if (n.moving) { c.save(); c.shadowColor = C.hub; c.shadowBlur = 14; }
    rocketGlyph(c, n.x, n.y, s, n.fill ?? TONE_COLOR.run, n.moving ? 0.9 + (anim ? 0.1 * Math.sin(t * 20) : 0) : n.running && anim ? 0.3 + 0.15 * Math.sin(t * 12) : 0, stroke);
    if (n.moving) c.restore();
  }
  if (n.tag) {
    const ty = n.y + s * (n.docked ? 0.95 : 0.8);
    c.font = `800 ${Math.round(n.w * 0.26)}px ${FONT}`;
    const w = c.measureText(n.tag).width + 8;
    rr(c, n.x - w / 2, ty - n.w * 0.17, w, n.w * 0.34, 4); c.fillStyle = n.fill ?? TONE_COLOR.done; c.fill();
    txt(c, n.tag, n.x, ty + 1, `800 ${Math.round(n.w * 0.26)}px ${FONT}`, C.ink, 'center', 'middle');
  }
}

function selRing(c: Ctx, n: SceneNode, t: number) {
  c.save(); c.setLineDash([10, 8]); c.lineDashOffset = -t * 20;
  rr(c, n.x - n.w / 2 - 12, n.y - n.h / 2 - 12, n.w + 24, n.h + 24, 16);
  c.strokeStyle = '#ffffff'; c.lineWidth = 2; c.stroke(); c.restore();
}

/** Screen-space labels at constant pixel size (like the mockup's summary cards). */
function drawLabel(c: Ctx, n: SceneNode, cam: Camera, vp: Viewport) {
  if (n.kind === 'unit') return;
  const r = screenRect(n, cam, vp);
  if (r.x > vp.w || r.y > vp.h || r.x + r.w < 0 || r.y + r.h + 40 < 0) return;
  if (n.kind === 'zone' || n.kind === 'box' || n.kind === 'line') {
    if (r.w < 90) return;
    const max = n.kind === 'line' ? Math.max(80, 270 * cam.z) : r.w - 40;
    const f1 = `700 ${n.kind === 'line' ? 14 : 16}px ${FONT}`;
    const f2 = `500 11px ${BODY}`;
    c.font = f1; txt(c, fit(c, n.label, max), r.x + 14, r.y + 24, f1, '#e6ecf8');
    c.font = f2; txt(c, fit(c, n.sublabel, max), r.x + 14, r.y + 42, f2, '#8791a5');
    return;
  }
  if (n.kind === 'hub') {
    if (r.w < 60) return;
    txt(c, n.label, r.x + r.w / 2, r.y + r.h * 0.2, `700 ${Math.round(Math.max(12, Math.min(30, r.w * 0.09)))}px ${FONT}`, C.hub, 'center');
    return;
  }
  if (r.w < 20) return;
  const cx = r.x + r.w / 2, below = r.y + r.h + 15, max = Math.max(n.kind === 'dock' || n.key === 'worker-main' ? 180 : 64, r.w * 1.4);
  const f1 = r.w >= 60 ? `600 13px ${FONT}` : `600 10px ${FONT}`;
  // Machines carry "S4 · Requirements Analysis": code on the first line, the stage name wrapped
  // under it (as wide as the gap to the next machine). Too small to read ⇒ code only, never "S4 · Req…".
  const [code, name] = n.kind === 'machine' ? n.label.split(' · ') : [n.label, ''];
  c.font = f1; txt(c, fit(c, code, max), cx, below, f1, C.text, 'center');
  let y = below + 15;
  if (name && r.w >= 60) {
    const fn = `500 11px ${BODY}`; c.font = fn;
    for (const l of wrap2(c, name, Math.max(max, cam.z * MACH.gap - 8))) if (l) { txt(c, l, cx, y, fn, C.text, 'center'); y += 14; }
  }
  if (r.w >= 60 && n.sublabel) { const f2 = `500 11px ${FONT}`; c.font = f2; txt(c, fit(c, n.sublabel, max), cx, y, f2, C.muted, 'center'); }
}

export function drawScene(c: Ctx, scene: Scene, cam: Camera, vp: Viewport, o: DrawOpts): void {
  const { dpr, t } = o;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.fillStyle = C.bg; c.fillRect(0, 0, vp.w, vp.h);

  // World pass.
  c.setTransform(dpr * cam.z, 0, 0, dpr * cam.z, dpr * (vp.w / 2 - cam.x * cam.z), dpr * (vp.h / 2 - cam.y * cam.z));
  drawGrid(c, cam, vp);
  for (const b of scene.bands) drawBand(c, b);
  for (const b of scene.belts) belt(c, b, t, cam.z);
  const byId = new Map(scene.nodes.map((n) => [n.id, n]));
  for (const n of scene.nodes) { const p = n.parentId ? byId.get(n.parentId) : undefined; if (p) link(c, p, n); }
  for (const b of scene.batons ?? []) baton(c, b, t, !!o.still);
  for (const n of scene.nodes) drawNode(c, n, t, cam.z, o.icon, !!o.still);
  const sel = o.selectedId ? byId.get(o.selectedId) : undefined;
  if (sel) selRing(c, sel, t);

  // Screen pass: labels, phase titles and ❓ bubbles at constant pixel size.
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  for (const b of scene.bands) {
    const [sx, sy] = worldToScreen(cam, vp, b.x0 + 12, b.y0 + 8);
    txt(c, b.label.toUpperCase(), sx, sy + 12, `700 11px ${FONT}`, BAND_COLOR[b.phase]);
  }
  for (const n of scene.nodes) drawLabel(c, n, cam, vp);
  for (const n of scene.nodes) {
    if (n.badge <= 0) continue;
    const [bx, by] = badgeCenterScreen(n, cam, vp);
    qBubble(c, bx, by, t, n.badge);
  }
  for (const n of scene.nodes) {
    if (!n.wait) continue;
    const [bx, by] = waitCenterScreen(n, cam, vp);
    waitBubble(c, bx, by, t, !!o.still, n.kind === 'unit');
  }
}
