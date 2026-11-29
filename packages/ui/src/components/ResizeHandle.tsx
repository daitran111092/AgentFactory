import { useEffect, useRef } from 'react';

const LS_KEY = 'af.sidebarWidth';
const MIN_W = 200;
const MAX_W = 500;

interface ResizeHandleProps {
  onResize: (width: number) => void;
  /** Element being resized (default: the Session sidebar). */
  target?: () => HTMLElement | null;
  /** 'left' = the handle sits on the left edge: dragging left grows the element (a right-hand column). */
  edge?: 'left' | 'right';
  min?: number;
  max?: number;
  storageKey?: string;
}

export function ResizeHandle({
  onResize, target = () => document.querySelector('.sidebar') as HTMLElement | null,
  edge = 'right', min = MIN_W, max = MAX_W, storageKey = LS_KEY,
}: ResizeHandleProps) {
  const dragging = useRef(false);
  const startX = useRef(0);
  const startW = useRef(0);

  const onMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    dragging.current = true;
    startX.current = e.clientX;
    const el = target();
    startW.current = el ? el.getBoundingClientRect().width : 260;
    const widthAt = (x: number) => {
      const delta = (x - startX.current) * (edge === 'left' ? -1 : 1);
      return Math.min(max, Math.max(min, startW.current + delta));
    };

    const onMouseMove = (ev: MouseEvent) => {
      if (!dragging.current) return;
      onResize(widthAt(ev.clientX));
    };

    const onMouseUp = (ev: MouseEvent) => {
      if (!dragging.current) return;
      dragging.current = false;
      const newW = widthAt(ev.clientX);
      onResize(newW);
      try { localStorage.setItem(storageKey, String(newW)); } catch { /* ignore */ }
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
    };

    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
  };

  useEffect(() => () => { dragging.current = false; }, []);

  return <div className={`resize-handle${edge === 'left' ? ' left' : ''}`} onMouseDown={onMouseDown} aria-hidden="true" />;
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
  return loadWidth(LS_KEY, 260, MIN_W, MAX_W);
}
