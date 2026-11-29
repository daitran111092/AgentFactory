/** Digital rain behind the scene's look (spec #9): a 2D canvas over the WebGL canvas with mix-blend-mode: screen. */
export const GLYPHS = 'アイウエオカキクケコサシスセソタチツテト0123456789ABCDEF<>{}=+*'.split('');
export interface RainColumn { x: number; y: number; v: number; on: boolean }

/** Columns on a `fontPx` grid, only right of `leftFrac` (never behind the chat) and left of the last `rightPx` (never over the
 *  parts panel); heads seeded across [-400, height] so a first / frozen frame is populated. */
export function rainColumns(width: number, fontPx: number, leftFrac: number, rnd: () => number = Math.random, height = 0, rightPx = 0): RainColumn[] {
  const first = Math.ceil((width * leftFrac) / fontPx), end = Math.floor((width - rightPx) / fontPx);   // a glyph at x spans [x, x + fontPx)
  return Array.from({ length: Math.max(0, end - first) }, (_, k) => ({
    x: (first + k) * fontPx, y: -400 + rnd() * (400 + height), v: 40 + rnd() * 90, on: rnd() < 0.42,
  }));
}

const FONT_PX = 15, TRAIL = 14;
/** No glyphs above this (px): the crumbs / HUD strip stays readable. */
export const RAIN_TOP = 48;
export class Rain {
  private cols: RainColumn[] = []; private w = 1; private h = 1;
  private readonly g: CanvasRenderingContext2D | null;
  /** `rightPx`: the right strip kept clear (the parts panel column). */
  constructor(private readonly canvas: HTMLCanvasElement, private readonly leftFrac: number, private readonly rightPx = 0) { this.g = canvas.getContext('2d'); }
  resize(w: number, h: number, dpr: number): void {
    this.w = w; this.h = h;
    this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
    this.g?.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.cols = rainColumns(w, FONT_PX, this.leftFrac, Math.random, h, this.rightPx);
  }
  /** `enabled` false clears it (low quality); `still` draws the current frame without moving (reduced motion). */
  step(dt: number, o: { still: boolean; enabled: boolean }): void {
    const g = this.g; if (!g) return;
    g.clearRect(0, 0, this.w, this.h);
    if (!o.enabled) return;
    g.font = `500 ${FONT_PX}px "JetBrains Mono", monospace`;
    this.cols.forEach((c, i) => {
      if (!c.on) return;
      if (!o.still) { c.y += c.v * dt; if (c.y > this.h + 200) { c.y = -Math.random() * 300; c.v = 40 + Math.random() * 90; } }
      const head = Math.floor(c.y / FONT_PX) * FONT_PX;
      for (let k = 0; k < TRAIL; k++) {
        const y = head - k * FONT_PX; if (y < RAIN_TOP || y > this.h) continue;
        g.fillStyle = k === 0 ? 'rgba(220,255,250,.9)' : `rgba(94,234,212,${0.55 * (1 - k / TRAIL)})`;
        g.fillText(GLYPHS[(i * 7 + k * 13 + Math.floor(c.y / FONT_PX)) % GLYPHS.length], c.x, y);
      }
    });
  }
}
