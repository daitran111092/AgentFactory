// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useEffect } from 'react';
import { render, fireEvent, cleanup } from '@testing-library/react';
import { DeskPanes, clampRatio, layout, MIN_PANE_W, MIN_PANE_H } from '../src/components/DeskPanes.tsx';
import { addPane, closePane, openSession, type Desk, type Dir, type DesksState } from '../src/state/desks.ts';

afterEach(cleanup);

const mk = (n: number, dir: Dir = 'row', focus = 0): Desk => ({
  id: 'd', name: null, dir, focus,
  panes: Array.from({ length: n }, (_, i) => ({ id: `p${i}`, session: null })),
  ratios: { outer: 0.5, inner1: 0.5, inner2: 0.5 },
});

function setup(desk: Desk) {
  const onFocus = vi.fn(), onRatio = vi.fn();
  const r = render(<DeskPanes desk={desk} renderPane={(_p, i) => <span>pane-{i}</span>} onFocus={onFocus} onRatio={onRatio} />);
  return { ...r, onFocus, onRatio };
}

describe('clampRatio', () => {
  it('keeps both sides >= minPx', () => {
    expect(MIN_PANE_W).toBe(280); expect(MIN_PANE_H).toBe(200);
    expect(clampRatio(0.05, 1000, 280)).toBe(0.28);
    expect(clampRatio(0.9, 1000, 280)).toBe(0.72);
    expect(clampRatio(0.5, 400, 280)).toBe(0.5);
  });
});

describe('DeskPanes', () => {
  it('n=1: one pane, no separator, no focus outline', () => {
    const { getAllByTestId, queryAllByRole } = setup(mk(1));
    expect(getAllByTestId('desk-pane')).toHaveLength(1);
    expect(queryAllByRole('separator')).toHaveLength(0);
    expect(getAllByTestId('desk-pane')[0].className).not.toContain('desk-pane--focused');
  });
  it('n=2 row: A | B side by side on the outer ratio; outer divider; focused outline', () => {
    const { getByTestId, getAllByRole, container } = setup(mk(2, 'row'));
    expect(getByTestId('desk-divider-outer')).toHaveAttribute('aria-orientation', 'vertical');
    expect(getAllByRole('separator')).toHaveLength(1);
    expect(container.querySelectorAll('.desk-pane--focused')).toHaveLength(1);
    const { cells } = layout(mk(2, 'row'));
    expect(cells).toEqual([
      { x: { kind: 'first', r: 0.5 }, y: { kind: 'full' } },
      { x: { kind: 'second', r: 0.5 }, y: { kind: 'full' } },
    ]);
  });
  it('n=2 col: A over B', () => {
    const { getByTestId } = setup(mk(2, 'col'));
    expect(getByTestId('desk-divider-outer')).toHaveAttribute('aria-orientation', 'horizontal');
    expect(layout(mk(2, 'col')).cells[1]).toEqual({ x: { kind: 'full' }, y: { kind: 'second', r: 0.5 } });
  });
  it('n=3 row: A | B on top (inner1), C full width below (outer)', () => {
    const d = { ...mk(3, 'row'), ratios: { outer: 0.6, inner1: 0.3, inner2: 0.5 } };
    const { getByTestId, getAllByRole } = setup(d);
    expect(getByTestId('desk-divider-outer')).toHaveAttribute('aria-orientation', 'horizontal');
    expect(getByTestId('desk-divider-inner1')).toHaveAttribute('aria-orientation', 'vertical');
    expect(getAllByRole('separator')).toHaveLength(2);
    expect(layout(d).cells).toEqual([
      { x: { kind: 'first', r: 0.3 }, y: { kind: 'first', r: 0.6 } },
      { x: { kind: 'second', r: 0.3 }, y: { kind: 'first', r: 0.6 } },
      { x: { kind: 'full' }, y: { kind: 'second', r: 0.6 } },
    ]);
  });
  it('n=3 col: A over B on the left, C full height on the right', () => {
    expect(layout(mk(3, 'col')).cells[2]).toEqual({ x: { kind: 'second', r: 0.5 }, y: { kind: 'full' } });
    expect(layout(mk(3, 'col')).cells[0]).toEqual({ x: { kind: 'first', r: 0.5 }, y: { kind: 'first', r: 0.5 } });
  });
  it('n=4 col: 3 separators; C | D split by inner2', () => {
    const d = { ...mk(4, 'col'), ratios: { outer: 0.5, inner1: 0.5, inner2: 0.7 } };
    const { getAllByRole, getByTestId } = setup(d);
    expect(getAllByRole('separator')).toHaveLength(3);
    expect(getByTestId('desk-divider-inner2')).toHaveAttribute('aria-orientation', 'horizontal');
    expect(layout(d).cells[3]).toEqual({ x: { kind: 'second', r: 0.5 }, y: { kind: 'second', r: 0.7 } });
  });
  it('mousedown on pane 2 focuses it', () => {
    const { getAllByTestId, onFocus } = setup(mk(3));
    fireEvent.mouseDown(getAllByTestId('desk-pane')[2]);
    expect(onFocus).toHaveBeenCalledWith(2);
  });
  it('dragging outer divider reports clamped ratio', () => {
    const { getByTestId, onRatio } = setup(mk(2, 'row'));
    const div = getByTestId('desk-divider-outer');
    vi.spyOn(div.parentElement!, 'getBoundingClientRect').mockReturnValue(
      { left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600, x: 0, y: 0, toJSON() {} } as DOMRect);
    fireEvent.pointerDown(div, { clientX: 500, clientY: 10 });
    fireEvent.pointerMove(document, { clientX: 300, clientY: 10 });
    expect(onRatio).toHaveBeenLastCalledWith('outer', 0.3);
    fireEvent.pointerUp(document, { clientX: 300, clientY: 10 });
    onRatio.mockClear();
    fireEvent.pointerMove(document, { clientX: 100, clientY: 10 });
    expect(onRatio).not.toHaveBeenCalled();
  });
  it('divider: arrow keys along its axis, Home/End clamp, double-click evens the split', () => {
    const { getByTestId, onRatio } = setup(mk(2, 'row'));
    const div = getByTestId('desk-divider-outer');
    vi.spyOn(div.parentElement!, 'getBoundingClientRect').mockReturnValue(
      { left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600, x: 0, y: 0, toJSON() {} } as DOMRect);
    expect(div).toHaveAttribute('tabindex', '0');
    expect(div).toHaveAttribute('aria-valuenow', '50');
    fireEvent.keyDown(div, { key: 'ArrowRight' });
    expect(onRatio).toHaveBeenLastCalledWith('outer', 0.52);
    fireEvent.keyDown(div, { key: 'ArrowLeft', shiftKey: true });
    expect(onRatio).toHaveBeenLastCalledWith('outer', 0.4);
    fireEvent.keyDown(div, { key: 'Home' });
    expect(onRatio).toHaveBeenLastCalledWith('outer', 0.28); // MIN_PANE_W 280 of 1000
    fireEvent.keyDown(div, { key: 'End' });
    expect(onRatio).toHaveBeenLastCalledWith('outer', 0.72);
    onRatio.mockClear();
    fireEvent.keyDown(div, { key: 'ArrowDown' }); // not this divider's axis
    expect(onRatio).not.toHaveBeenCalled();
    fireEvent.doubleClick(div);
    expect(onRatio).toHaveBeenLastCalledWith('outer', 0.5);
  });
  it('every pane keeps the minimum size: split positions are clamped, the area has a minimum and scrolls', () => {
    const { container, getAllByTestId } = setup(mk(4, 'row'));
    const area = container.querySelector('.desk-panes-area') as HTMLElement;
    expect(area.style.minWidth).toBe(`${2 * MIN_PANE_W + 5}px`);
    expect(area.style.minHeight).toBe(`${2 * MIN_PANE_H + 5}px`);
    const a = getAllByTestId('desk-pane')[0].style;
    expect(a.width).toContain(`clamp(${MIN_PANE_W + 2.5}px, 50%, 100% - ${MIN_PANE_W + 2.5}px)`);
    expect(a.height).toContain(`clamp(${MIN_PANE_H + 2.5}px, 50%, 100% - ${MIN_PANE_H + 2.5}px)`);
  });

  describe('pane content does not remount when panes are added or closed', () => {
    let mounts: Record<string, number> = {};
    function Probe({ id }: { id: string }) {
      useEffect(() => { mounts[id] = (mounts[id] ?? 0) + 1; }, [id]);
      return <span data-testid={`probe-${id}`}>{id}</span>;
    }
    const view = (d: Desk) => <DeskPanes desk={d} renderPane={(p) => <Probe id={p.session ?? p.id} />} onFocus={() => {}} onRatio={() => {}} />;
    const active = (s: DesksState) => s.desks[0];

    it('1→2→3→4 via open beside / add pane, then closing B keeps A, C, D mounted', () => {
      mounts = {};
      let s: DesksState = { activeId: 'd', desks: [{ ...mk(0), panes: [{ id: 'p0', session: 'A' }] }] };
      const r = render(view(active(s)));
      const nodeA = r.getByTestId('probe-A');
      s = openSession(s, 'B'); r.rerender(view(active(s)));
      s = addPane(s); r.rerender(view(active(s)));
      const cId = active(s).panes[2].id;
      s = addPane(s); r.rerender(view(active(s)));
      expect(r.getAllByTestId('desk-pane')).toHaveLength(4);
      const nodeC = r.getByTestId(`probe-${cId}`);
      s = closePane(s, 1); r.rerender(view(active(s)));
      expect(r.getAllByTestId('desk-pane')).toHaveLength(3);
      expect(r.queryByTestId('probe-B')).toBeNull();
      expect(r.getByTestId(`probe-${cId}`)).toBe(nodeC); // C moved from slot 2 to slot 1 without remounting
      s = closePane(s, 2); r.rerender(view(active(s)));
      s = closePane(s, 1); r.rerender(view(active(s)));
      expect(r.getAllByTestId('desk-pane')).toHaveLength(1);
      expect(mounts.A).toBe(1); // never remounted through 1→2→3→4→3→2→1
      expect(mounts.B).toBe(1);
      expect(mounts[cId]).toBe(1);
      expect(r.getByTestId('probe-A')).toBe(nodeA); // same DOM node, not a fresh copy
    });

    it('after a close leaves DOM focus nowhere, the focused pane\'s composer gets it (autoFocus no longer re-runs)', () => {
      let s: DesksState = { activeId: 'd', desks: [{ ...mk(0), panes: [{ id: 'p0', session: 'A' }] }] };
      s = openSession(s, 'B');
      const v = (d: Desk) => <DeskPanes desk={d} renderPane={(p) => <textarea data-testid="composer-input" aria-label={p.session ?? ''} />} onFocus={() => {}} onRatio={() => {}} />;
      const r = render(v(active(s)));
      (document.activeElement as HTMLElement | null)?.blur();
      s = closePane(s, 1); r.rerender(v(active(s)));
      expect(document.activeElement).toBe(r.getByLabelText('A'));
    });

    it('closing the first pane keeps the others (and their DOM) mounted', () => {
      mounts = {};
      let s: DesksState = { activeId: 'd', desks: [{ ...mk(0), panes: [{ id: 'p0', session: 'A' }] }] };
      s = openSession(s, 'B'); s = openSession(s, 'C');
      const r = render(view(active(s)));
      const nodeC = r.getByTestId('probe-C');
      s = closePane(s, 0); r.rerender(view(active(s)));
      expect(r.getByTestId('probe-C')).toBe(nodeC);
      expect(mounts).toEqual({ A: 1, B: 1, C: 1 });
    });
  });
});
