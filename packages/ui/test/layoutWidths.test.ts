import { describe, it, expect } from 'vitest';
import { CHAT_MIN_W, RAIL_W, STACK_BELOW, chatLayout, fitColumns, fitSplit, MIN_MAIN_W, RIGHT_W, SIDEBAR_W, SPLIT_W } from '../src/layoutWidths.ts';

describe('fitColumns', () => {
  it('keeps saved widths when the window is wide enough', () => {
    expect(fitColumns(1600, 300, 320)).toMatchObject({ side: 300, right: 320 });
  });

  it('shrinks the right column first, then the sidebar, never below their minimums', () => {
    // 300 + 320 + 420 = 1040: 40px too wide for 1000 → right gives 40.
    expect(fitColumns(1000, 300, 320)).toMatchObject({ side: 300, right: 280 });
    // 900: right drops to its min (220), the sidebar gives the rest (300 → 260).
    expect(fitColumns(900, 300, 320)).toMatchObject({ side: 260, right: RIGHT_W.min });
    // Tiny window: both at their minimums.
    expect(fitColumns(500, 300, 320)).toMatchObject({ side: SIDEBAR_W.min, right: RIGHT_W.min });
  });

  it('handles a collapsed sidebar (36px rail) and no right column', () => {
    expect(fitColumns(700, null, 320)).toMatchObject({ right: 700 - 36 - MIN_MAIN_W });
    expect(fitColumns(500, 400, null)).toMatchObject({ side: SIDEBAR_W.min, right: 0 });
  });

  it('limits how far each column can be dragged', () => {
    const f = fitColumns(1200, 260, 280);
    expect(f.sideMax).toBe(SIDEBAR_W.max); // 1200 - 420 - 280 = 500
    expect(f.rightMax).toBe(1200 - MIN_MAIN_W - 260);
    expect(fitColumns(600, 260, 280).rightMax).toBe(RIGHT_W.min);
  });
});

describe('Chat | File split widths', () => {
  it('fitColumns keeps a bigger main area when asked (the split needs chat + files)', () => {
    const need = CHAT_MIN_W + SPLIT_W.min;
    expect(fitColumns(1200, 260, 320, need)).toMatchObject({ side: 260, right: 1200 - 260 - need });
    expect(fitColumns(1200, 260, 280, need).rightMax).toBe(Math.max(RIGHT_W.min, 1200 - need - 260));
  });

  it('fitSplit keeps the saved width, shrinks it so the chat keeps its minimum, never below the panel minimum', () => {
    expect(fitSplit(1400, 560)).toEqual({ files: 560, max: 1400 - CHAT_MIN_W });
    expect(fitSplit(900, 700)).toEqual({ files: 900 - CHAT_MIN_W, max: 900 - CHAT_MIN_W });
    expect(fitSplit(500, 700)).toEqual({ files: SPLIT_W.min, max: SPLIT_W.min });
    expect(fitSplit(4000, 3000).files).toBe(SPLIT_W.max);
  });
});

describe('chatLayout', () => {
  const o = { side: 260, right: 280, rightRail: false, split: false, splitW: 560 };
  it('no split: plain fitColumns', () => {
    const l = chatLayout(1400, o);
    expect(l).toMatchObject({ stacked: false, files: 0, main: 1400 - 260 - 280 });
  });
  it('split side by side when the main area is wide enough; a right rail counts 36px', () => {
    const l = chatLayout(1600, { ...o, right: null, rightRail: true, split: true });
    expect(l.stacked).toBe(false);
    expect(l.main).toBe(1600 - 260 - RAIL_W);
    expect(l.files).toBe(560);
  });
  it('stacks the files under the chat when even squeezed columns leave less than STACK_BELOW', () => {
    const l = chatLayout(1100, { ...o, split: true });
    expect(l.stacked).toBe(true);
    expect(l.main).toBeLessThan(STACK_BELOW);
    expect(l.fit).toMatchObject({ side: 260, right: 280 }); // columns keep their widths when stacked
    expect(chatLayout(1100, { ...o, side: null, right: null, rightRail: true, split: true }).stacked).toBe(false);
  });
});
