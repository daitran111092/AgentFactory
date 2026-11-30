import { t } from '@af/shared';
import { useEffect, useRef } from 'react';

import { SIDEBAR_W } from '../layoutWidths.ts';

const LS_KEY = 'af.sidebarWidth';
const { def: DEF_W, min: MIN_W, max: MAX_W } = SIDEBAR_W;
/** Arrow-key step in px; Shift makes it bigger. */
const STEP = 10;
const BIG_STEP = 40;

interface ResizeHandleProps {
  onResize: (width: number) => void;
  /** Element being resized (default: the Session sidebar). */
  target?: () => HTMLElement | null;
  /** 'left' = the handle sits on the left edge: dragging left grows the element (a right-hand column). */
  edge?: 'left' | 'right';
  min?: number;
  /** Largest width that is saved (End jumps here). */
  max?: number;
  /** How wide it may get right now (the window may be too narrow for `max`): caps drag and arrow keys.
   *  The saved width is not shrunk to it on reset / End, so it comes back on a wider window. */
  limit?: number;
  /** Width restored by double-click. */
  def?: number;
  storageKey?: string;
  /** Current width, exposed to assistive tech as aria-valuenow. */
  value?: number;
  label?: string;
}

function save(key: string, w: number) {
  try { localStorage.setItem(key, String(w)); } catch { /* ignore */ }
}

/** Drag (mouse, pen or touch), arrow keys (Shift = bigger steps), Home/End, or double-click to reset. */
export function ResizeHandle({
  onResize, target = () => document.querySelector('.sidebar') as HTMLElement | null,
  edge = 'right', min = MIN_W, max = MAX_W, limit, def = DEF_W, storageKey = LS_KEY, value, label,
}: ResizeHandleProps) {
  /** Ends an in-progress drag; also run on unmount so no document listener outlives the handle. */
  const stopDrag = useRef<(() => void) | null>(null);
  const clamp = (w: number, hi = max) => Math.min(hi, Math.max(min, Math.round(w)));
  /** Bounds for drag / arrows: what fits on screen now. */
  const clampNow = (w: number) => clamp(w, Math.max(min, Math.min(max, limit ?? max)));
  const commit = (w: number) => { onResize(w); save(storageKey, w); };
  const currentWidth = () => target()?.getBoundingClientRect().width ?? def;

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    stopDrag.current?.();
    const handle = e.currentTarget;
    const startX = e.clientX;
    const startW = currentWidth();
    const widthAt = (x: number) => clampNow(startW + (x - startX) * (edge === 'left' ? -1 : 1));
    /** Last dragged width; null until the pointer moves, so a plain click never rewrites the saved width
     *  (the on-screen width may be one the window squeezed). */
    let last: number | null = null;
    // Capture keeps the drag alive over the Monaco editor / xterm canvases, which would otherwise eat the moves.
    try { handle.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
    document.body.classList.add('col-resizing');

    const onMove = (ev: PointerEvent) => {
      if (last === null && ev.clientX === startX) return;
      last = widthAt(ev.clientX);
      onResize(last);
    };
    const end = (ev: PointerEvent) => {
      stop();
      if (ev.type === 'pointerup' && (last !== null || ev.clientX !== startX)) commit(widthAt(ev.clientX));
      else if (last !== null) commit(last); // pointercancel: keep (and save) what is on screen
    };
    const stop = () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', end);
      document.removeEventListener('pointercancel', end);
      document.body.classList.remove('col-resizing');
      stopDrag.current = null;
    };
    stopDrag.current = stop;
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', end);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? BIG_STEP : STEP;
    const grow = edge === 'left' ? 'ArrowLeft' : 'ArrowRight';
    const shrink = edge === 'left' ? 'ArrowRight' : 'ArrowLeft';
    let w: number;
    if (e.key === grow) w = clampNow(currentWidth() + step);
    else if (e.key === shrink) w = clampNow(currentWidth() - step);
    else if (e.key === 'Home') w = min;
    else if (e.key === 'End') w = max;
    else return;
    e.preventDefault();
    commit(w);
  };

  useEffect(() => () => stopDrag.current?.(), []);

  return (
    <div
      className={`resize-handle${edge === 'left' ? ' left' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label ?? t('layout.resizeSidebar')}
      title={label ?? t('layout.resizeSidebar')}
      aria-valuemin={min}
      aria-valuemax={Math.max(min, Math.min(max, limit ?? max))}
      aria-valuenow={value === undefined ? undefined : Math.round(value)}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => commit(clamp(def))}
    />
  );
}

/** A saved width from localStorage, or `def` when missing/out of range. */
export function loadWidth(key: string, def: number, min: number, max: number): number {
  try {
    const v = localStorage.getItem(key);
    if (v) {
      const n = Number(v);
      if (Number.isFinite(n) && n >= min && n <= max) return n;
    }
  } catch { /* ignore */ }
  return def;
}

export function loadSidebarWidth(): number {
  return loadWidth(LS_KEY, DEF_W, MIN_W, MAX_W);
}
