import { useEffect, useState } from 'react';

/** The chat / files area never gets narrower than this because of the side columns. */
export const MIN_MAIN_W = 420;
/** The collapsed session rail. */
export const RAIL_W = 36;

export const SIDEBAR_W = { def: 260, min: 200, max: 500 };
export const RIGHT_W = { key: 'af.rightColWidth', def: 280, min: 220, max: 520 };
/** Chat | File split (Chat mode): the files panel's width; the chat side keeps at least CHAT_MIN_W. */
export const SPLIT_W = { key: 'af.splitFilesWidth', def: 560, min: 360, max: 1600 };
export const CHAT_MIN_W = 360;

interface Fit {
  /** Widths to render (the saved ones, shrunk when the window is too narrow). */
  side: number;
  right: number;
  /** How wide each column may be dragged right now without squeezing the main area. */
  sideMax: number;
  rightMax: number;
}

/** Fit the side columns into `vw` while keeping MIN_MAIN_W for the main area: the right column gives way
 *  first, then the sidebar, neither below its minimum. `side` / `right` = null when that column is not shown.
 *  The saved widths are left untouched, so they come back once the window is wide enough again. */
export function fitColumns(vw: number, side: number | null, right: number | null, minMain = MIN_MAIN_W): Fit {
  const sideW = side ?? RAIL_W;
  const rightW = right ?? 0;
  let excess = sideW + rightW + minMain - vw;
  let r = rightW;
  let s = sideW;
  if (excess > 0 && right !== null) {
    const give = Math.min(excess, Math.max(0, r - RIGHT_W.min));
    r -= give; excess -= give;
  }
  if (excess > 0 && side !== null) {
    s -= Math.min(excess, Math.max(0, s - SIDEBAR_W.min));
  }
  const room = (other: number, min: number, max: number) => Math.max(min, Math.min(max, vw - minMain - other));
  return {
    side: s,
    right: r,
    sideMax: room(r, SIDEBAR_W.min, SIDEBAR_W.max),
    rightMax: room(s, RIGHT_W.min, RIGHT_W.max),
  };
}

/** Files panel width in the Chat | File split: the saved width, shrunk so the chat keeps CHAT_MIN_W of `mainW`
 *  (never below SPLIT_W.min). `max` = how wide it may be dragged right now. */
export function fitSplit(mainW: number, saved: number): { files: number; max: number } {
  const max = Math.max(SPLIT_W.min, Math.min(SPLIT_W.max, mainW - CHAT_MIN_W));
  return { files: Math.max(SPLIT_W.min, Math.min(saved, max)), max };
}

export function useViewportWidth(): number {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return w;
}
