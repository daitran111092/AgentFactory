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
/** Files panel height when it is stacked under the chat (narrow main area). */
export const SPLIT_H = { key: 'af.splitFilesHeight', def: 360, min: 180, max: 1400 };
/** Below this main-area width the files panel goes under the chat instead of beside it. */
export const STACK_BELOW = 880;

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

export interface ChatLayout {
  fit: Fit;
  /** Width left for the main area (chat, or chat + files). */
  main: number;
  /** Files panel under the chat instead of beside it. */
  stacked: boolean;
  /** Files panel width / drag limit when side by side (0 when stacked or no split). */
  files: number;
  filesMax: number;
}

/** The Chat-mode row: sidebar (`side` px, or the rail when null), main, right column (`right` px, a rail when
 *  `rightRail`, else none). With the split on, the side columns give way so chat + files fit side by side; when even
 *  that leaves less than STACK_BELOW, the files panel is stacked under the chat and the columns keep their widths. */
export function chatLayout(vw: number, o: { side: number | null; right: number | null; rightRail: boolean; split: boolean; splitW: number }): ChatLayout {
  const railR = o.rightRail ? RAIL_W : 0;
  const mainOf = (f: Fit) => vw - railR - (o.side !== null ? f.side : RAIL_W) - (o.right !== null ? f.right : 0);
  if (o.split) {
    const fit = fitColumns(vw - railR, o.side, o.right, CHAT_MIN_W + SPLIT_W.min);
    const main = mainOf(fit);
    if (main >= STACK_BELOW) {
      const sp = fitSplit(main, o.splitW);
      return { fit, main, stacked: false, files: sp.files, filesMax: sp.max };
    }
  }
  const fit = fitColumns(vw - railR, o.side, o.right);
  return { fit, main: mainOf(fit), stacked: o.split, files: 0, filesMax: 0 };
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
