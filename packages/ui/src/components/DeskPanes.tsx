import { t } from '@af/shared';
import { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import type { Desk, Dir, Pane } from '../state/desks.ts';

export const MIN_PANE_W = 280;
export const MIN_PANE_H = 200;
/** Divider thickness in px. */
export const DIVIDER = 5;
const HALF = DIVIDER / 2;

type RatioKey = 'outer' | 'inner1' | 'inner2';

/** Clamp a split ratio so both sides stay >= minPx; if the total is too small, keep the middle. */
export function clampRatio(value: number, totalPx: number, minPx: number): number {
  if (!(totalPx > 0)) return 0.5;
  const min = minPx / totalPx;
  if (min >= 0.5) return 0.5;
  return Math.min(1 - min, Math.max(min, value));
}

interface Props {
  desk: Desk;
  renderPane(pane: Pane, index: number): ReactNode;
  onFocus(index: number): void;
  onRatio(key: RatioKey, value: number): void;
}

/** A span along one axis of the panes area: the whole axis, or the part before/after a split at `r`. */
type Seg = { kind: 'full' } | { kind: 'first' | 'second'; r: number };
const FULL: Seg = { kind: 'full' };

/** Split position along an axis, kept >= `min` px (+ half a divider) from both ends, so panes never shrink below min. */
const at = (r: number, min: number) => `clamp(${min + HALF}px, ${r * 100}%, calc(100% - ${min + HALF}px))`;

function span(seg: Seg, min: number): { pos: string; size: string } {
  if (seg.kind === 'full') return { pos: '0px', size: '100%' };
  const b = at(seg.r, min);
  return seg.kind === 'first'
    ? { pos: '0px', size: `calc(${b} - ${HALF}px)` }
    : { pos: `calc(${b} + ${HALF}px)`, size: `calc(100% - ${b} - ${HALF}px)` };
}

/** Absolute box from an x span and a y span. */
function box(x: Seg, y: Seg): CSSProperties {
  const h = span(x, MIN_PANE_W), v = span(y, MIN_PANE_H);
  return { left: h.pos, width: h.size, top: v.pos, height: v.size };
}

interface Cell { x: Seg; y: Seg }
interface Line { id: RatioKey; dir: Dir; r: number; along: Seg }

/**
 * The spec's fixed layout (n, dir, ratios) as flat boxes. Worked out for dir=row (A|B on top, C(|D) below) and
 * transposed for dir=col. Panes and dividers are flat siblings positioned absolutely, so adding or closing a pane
 * never moves another pane to a different place in the React tree (no remount: scroll, card answers, no refetch).
 */
export function layout(desk: Desk): { cells: Cell[]; lines: Line[] } {
  const { dir, ratios } = desk;
  const n = Math.max(1, desk.panes.length);
  // `a` = along dir (first split direction), `c` = across it.
  type Raw = { a: Seg; c: Seg };
  let raw: Raw[];
  let lines: { id: RatioKey; acrossDir: boolean; r: number; along: Seg }[];
  if (n === 1) {
    raw = [{ a: FULL, c: FULL }];
    lines = [];
  } else if (n === 2) {
    raw = [{ a: { kind: 'first', r: ratios.outer }, c: FULL }, { a: { kind: 'second', r: ratios.outer }, c: FULL }];
    lines = [{ id: 'outer', acrossDir: false, r: ratios.outer, along: FULL }];
  } else {
    const top: Seg = { kind: 'first', r: ratios.outer }, bottom: Seg = { kind: 'second', r: ratios.outer };
    raw = [
      { a: { kind: 'first', r: ratios.inner1 }, c: top },
      { a: { kind: 'second', r: ratios.inner1 }, c: top },
      n === 3 ? { a: FULL, c: bottom } : { a: { kind: 'first', r: ratios.inner2 }, c: bottom },
    ];
    if (n >= 4) raw.push({ a: { kind: 'second', r: ratios.inner2 }, c: bottom });
    lines = [
      { id: 'outer', acrossDir: true, r: ratios.outer, along: FULL },
      { id: 'inner1', acrossDir: false, r: ratios.inner1, along: top },
    ];
    if (n >= 4) lines.push({ id: 'inner2', acrossDir: false, r: ratios.inner2, along: bottom });
  }
  const row = dir === 'row';
  const cells = raw.map(({ a, c }) => (row ? { x: a, y: c } : { x: c, y: a }));
  // A divider splitting along dir separates panes side by side when dir=row (a vertical line → 'row' drag).
  const out: Line[] = lines.map(({ id, acrossDir, r, along }) => {
    const splitsX = row !== acrossDir;
    return { id, dir: splitsX ? 'row' : 'col', r, along };
  });
  return { cells, lines: out };
}

function lineBox(l: Line): CSSProperties {
  if (l.dir === 'row') {
    const v = span(l.along, MIN_PANE_H);
    return { left: `calc(${at(l.r, MIN_PANE_W)} - ${HALF}px)`, width: `${DIVIDER}px`, top: v.pos, height: v.size };
  }
  const h = span(l.along, MIN_PANE_W);
  return { top: `calc(${at(l.r, MIN_PANE_H)} - ${HALF}px)`, height: `${DIVIDER}px`, left: h.pos, width: h.size };
}

/** Arrow-key step as a share of the axis; Shift makes it bigger. */
const KEY_STEP = 0.02;
const BIG_KEY_STEP = 0.1;

/** Drag (mouse, pen or touch), arrow keys along its axis (Shift = bigger steps), Home/End, double-click = even split. */
function Divider({ line, onRatio }: { line: Line; onRatio: Props['onRatio'] }) {
  const { id, dir, r } = line;
  const row = dir === 'row';
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);
  /** The panes area: every divider's ratio is over its full axis. */
  const axis = (el: HTMLElement) => {
    const rect = el.parentElement?.getBoundingClientRect();
    return rect ? { start: row ? rect.left : rect.top, total: row ? rect.width : rect.height } : null;
  };
  const set = (el: HTMLElement, value: number) => {
    const a = axis(el);
    if (a) onRatio(id, clampRatio(value, a.total, row ? MIN_PANE_W : MIN_PANE_H));
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    stopDrag.current?.();
    const el = e.currentTarget;
    try { el.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
    const cls = row ? 'col-resizing' : 'row-resizing';
    document.body.classList.add(cls);
    const move = (ev: PointerEvent) => {
      const a = axis(el);
      if (!a || !(a.total > 0)) return;
      set(el, ((row ? ev.clientX : ev.clientY) - a.start) / a.total);
    };
    const stop = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', stop);
      document.removeEventListener('pointercancel', stop);
      document.body.classList.remove(cls);
      stopDrag.current = null;
    };
    stopDrag.current = stop;
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', stop);
    document.addEventListener('pointercancel', stop);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? BIG_KEY_STEP : KEY_STEP;
    const [back, fwd] = row ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    let v: number;
    if (e.key === fwd) v = r + step;
    else if (e.key === back) v = r - step;
    else if (e.key === 'Home') v = 0;
    else if (e.key === 'End') v = 1;
    else return;
    e.preventDefault();
    set(e.currentTarget, v);
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={row ? 'vertical' : 'horizontal'}
      aria-label={t('layout.resizePanes')}
      title={t('layout.resizePanes')}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(r * 100)}
      data-testid={`desk-divider-${id}`}
      className={`desk-divider desk-divider--${dir}`}
      style={lineBox(line)}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={(e) => set(e.currentTarget, 0.5)}
    />
  );
}

export function DeskPanes({ desk, renderPane, onFocus, onRatio }: Props) {
  const { panes, dir, focus } = desk;
  const n = panes.length;
  const { cells, lines } = layout(desk);
  const cols = n >= 3 || (n === 2 && dir === 'row') ? 2 : 1;
  const rows = n >= 3 || (n === 2 && dir === 'col') ? 2 : 1;
  const area = useRef<HTMLDivElement>(null);

  // Panes no longer remount when the set changes, so autoFocus doesn't re-run: after a close left DOM focus nowhere
  // (the clicked ✕ went away with its pane), put it back in the focused pane's composer.
  const ids = panes.map((p) => p.id).join('|');
  const prevIds = useRef(ids);
  useLayoutEffect(() => {
    if (prevIds.current === ids) return;
    prevIds.current = ids;
    const active = document.activeElement;
    if (active && active !== document.body) return; // focus is somewhere on purpose (a pane, sidebar, dialog…)
    area.current?.querySelector<HTMLElement>('[data-focused="true"] [data-testid="composer-input"]')?.focus();
  }, [ids]);

  return (
    <div className="desk-panes">
      <div ref={area} className="desk-panes-area"
        style={{ minWidth: cols * MIN_PANE_W + (cols - 1) * DIVIDER, minHeight: rows * MIN_PANE_H + (rows - 1) * DIVIDER }}>
        {panes.map((p, i) => (
          <div
            key={p.id}
            className={`desk-pane${n >= 2 && i === focus ? ' desk-pane--focused' : ''}`}
            data-testid="desk-pane"
            data-index={i}
            data-focused={i === focus ? 'true' : 'false'}
            style={box(cells[i].x, cells[i].y)}
            onMouseDownCapture={() => onFocus(i)}
            onFocusCapture={() => onFocus(i)}
          >
            {renderPane(p, i)}
          </div>
        ))}
        {lines.map((l) => <Divider key={l.id} line={l} onRatio={onRatio} />)}
      </div>
    </div>
  );
}
