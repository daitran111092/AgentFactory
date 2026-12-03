// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/react';
import { ResizeHandle, loadSidebarWidth } from '../src/components/ResizeHandle.tsx';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

beforeEach(() => {
  // Provide a mock .sidebar element so ResizeHandle can read its width
  const sidebar = document.createElement('div');
  sidebar.className = 'sidebar';
  Object.defineProperty(sidebar, 'getBoundingClientRect', {
    value: () => ({ width: 260, height: 600, top: 0, left: 0, right: 260, bottom: 600, x: 0, y: 0, toJSON: () => {} }),
    configurable: true,
  });
  document.body.appendChild(sidebar);
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('ResizeHandle', () => {
  it('mounts and renders a drag handle element', () => {
    const onResize = vi.fn();
    const { container } = render(<ResizeHandle onResize={onResize} />);
    const handle = container.querySelector('.resize-handle');
    expect(handle).toBeInTheDocument();
  });

  it('dragging (pointerdown -> pointermove -> pointerup) calls onResize with clamped new width', () => {
    const onResize = vi.fn();
    const { container } = render(<ResizeHandle onResize={onResize} />);
    const handle = container.querySelector('.resize-handle')!;

    // Start drag at x=100
    fireEvent.pointerDown(handle, { clientX: 100 });
    // Move right by 40px (260 + 40 = 300)
    fireEvent.pointerMove(document, { clientX: 140 });
    expect(onResize).toHaveBeenCalledWith(300);

    // Move left past minimum (260 - 100 = 160, clamped to 200)
    fireEvent.pointerMove(document, { clientX: 0 });
    expect(onResize).toHaveBeenCalledWith(200);

    // Move right past maximum (260 + 300 = 560, clamped to 500)
    fireEvent.pointerMove(document, { clientX: 400 });
    expect(onResize).toHaveBeenCalledWith(500);
  });

  it('pointerup saves the final width to localStorage', () => {
    const onResize = vi.fn();
    const { container } = render(<ResizeHandle onResize={onResize} />);
    const handle = container.querySelector('.resize-handle')!;

    fireEvent.pointerDown(handle, { clientX: 100 });
    fireEvent.pointerMove(document, { clientX: 160 }); // 260 + 60 = 320
    fireEvent.pointerUp(document, { clientX: 160 });

    expect(localStorage.getItem('af.sidebarWidth')).toBe('320');
  });
});

describe('ResizeHandle · top edge (height)', () => {
  const panel = () => {
    const el = document.createElement('div');
    Object.defineProperty(el, 'getBoundingClientRect', { value: () => ({ width: 800, height: 300 }), configurable: true });
    return el;
  };
  it('dragging up grows the height; arrows Up/Down step it; it is a horizontal separator', () => {
    const el = panel();
    const onResize = vi.fn();
    const { container } = render(<ResizeHandle onResize={onResize} target={() => el} edge="top" min={180} max={1000} def={360} storageKey="k.h" />);
    const h = container.querySelector('.resize-handle.top') as HTMLElement;
    expect(h).toHaveAttribute('aria-orientation', 'horizontal');
    fireEvent.pointerDown(h, { button: 0, clientX: 0, clientY: 500 });
    fireEvent.pointerMove(document, { clientX: 0, clientY: 400 });
    expect(onResize).toHaveBeenLastCalledWith(400);
    expect(document.body.classList.contains('row-resizing')).toBe(true);
    fireEvent.pointerUp(document, { clientX: 0, clientY: 400 });
    expect(localStorage.getItem('k.h')).toBe('400');
    expect(document.body.classList.contains('row-resizing')).toBe(false);
    fireEvent.keyDown(h, { key: 'ArrowUp' });
    expect(onResize).toHaveBeenLastCalledWith(310);
    fireEvent.keyDown(h, { key: 'ArrowDown' });
    expect(onResize).toHaveBeenLastCalledWith(290);
  });
});

describe('loadSidebarWidth', () => {
  it('returns 260 when localStorage is empty', () => {
    expect(loadSidebarWidth()).toBe(260);
  });

  it('returns stored value when valid', () => {
    localStorage.setItem('af.sidebarWidth', '380');
    expect(loadSidebarWidth()).toBe(380);
  });

  it('returns 260 for out-of-range stored value', () => {
    localStorage.setItem('af.sidebarWidth', '50');
    expect(loadSidebarWidth()).toBe(260);
  });
});

describe('ResizeHandle · left edge, custom target', () => {
  it('dragging left grows the target, clamps to min/max and saves under its own key', () => {
    const el = document.createElement('div');
    Object.defineProperty(el, 'getBoundingClientRect', { value: () => ({ width: 420 }), configurable: true });
    const onResize = vi.fn();
    const { container } = render(<ResizeHandle onResize={onResize} target={() => el} edge="left" min={300} max={600} storageKey="k.w" />);
    const handle = container.querySelector('.resize-handle.left')!;
    fireEvent.pointerDown(handle, { clientX: 500 });
    fireEvent.pointerMove(document, { clientX: 450 });
    expect(onResize).toHaveBeenLastCalledWith(470);
    fireEvent.pointerMove(document, { clientX: 0 });
    expect(onResize).toHaveBeenLastCalledWith(600);
    fireEvent.pointerUp(document, { clientX: 900 });
    expect(onResize).toHaveBeenLastCalledWith(300);
    expect(localStorage.getItem('k.w')).toBe('300');
    expect(localStorage.getItem('af.sidebarWidth')).toBeNull();
  });
});

describe('ResizeHandle · keyboard, double-click, a11y', () => {
  it('is a focusable vertical separator', () => {
    const { getByRole } = render(<ResizeHandle onResize={vi.fn()} value={260} />);
    const sep = getByRole('separator');
    expect(sep).toHaveAttribute('aria-orientation', 'vertical');
    expect(sep).toHaveAttribute('aria-valuenow', '260');
    expect(sep).toHaveAttribute('tabindex', '0');
  });

  it('arrow keys grow/shrink by 10 (Shift: 40), Home/End jump to min/max, and save', () => {
    const onResize = vi.fn();
    const { getByRole } = render(<ResizeHandle onResize={onResize} />);
    const sep = getByRole('separator');
    fireEvent.keyDown(sep, { key: 'ArrowRight' });
    expect(onResize).toHaveBeenLastCalledWith(270);
    expect(localStorage.getItem('af.sidebarWidth')).toBe('270');
    fireEvent.keyDown(sep, { key: 'ArrowLeft', shiftKey: true });
    expect(onResize).toHaveBeenLastCalledWith(220);
    fireEvent.keyDown(sep, { key: 'Home' });
    expect(onResize).toHaveBeenLastCalledWith(200);
    fireEvent.keyDown(sep, { key: 'End' });
    expect(onResize).toHaveBeenLastCalledWith(500);
    onResize.mockClear();
    fireEvent.keyDown(sep, { key: 'a' });
    expect(onResize).not.toHaveBeenCalled();
  });

  it('on a left-edge handle ArrowLeft grows the column', () => {
    const el = document.createElement('div');
    Object.defineProperty(el, 'getBoundingClientRect', { value: () => ({ width: 300 }), configurable: true });
    const onResize = vi.fn();
    const { getByRole } = render(<ResizeHandle onResize={onResize} target={() => el} edge="left" min={200} max={600} storageKey="k.w" />);
    fireEvent.keyDown(getByRole('separator'), { key: 'ArrowLeft' });
    expect(onResize).toHaveBeenLastCalledWith(310);
  });

  it('double-click restores the default width and saves it', () => {
    localStorage.setItem('k.w', '450');
    const onResize = vi.fn();
    const { getByRole } = render(<ResizeHandle onResize={onResize} def={280} storageKey="k.w" />);
    fireEvent.doubleClick(getByRole('separator'));
    expect(onResize).toHaveBeenLastCalledWith(280);
    expect(localStorage.getItem('k.w')).toBe('280');
  });

  it('a drag sets the body resizing class until it ends; pointercancel keeps the dragged width', () => {
    const onResize = vi.fn();
    const { getByRole } = render(<ResizeHandle onResize={onResize} />);
    const sep = getByRole('separator');
    fireEvent.pointerDown(sep, { clientX: 100 });
    expect(document.body).toHaveClass('col-resizing');
    fireEvent.pointerMove(document, { clientX: 150 });
    fireEvent.pointerCancel(document);
    expect(document.body).not.toHaveClass('col-resizing');
    expect(localStorage.getItem('af.sidebarWidth')).toBe('310');
    onResize.mockClear();
    fireEvent.pointerMove(document, { clientX: 200 });
    expect(onResize).not.toHaveBeenCalled();
  });

  it('unmounting mid-drag removes the listeners', () => {
    const onResize = vi.fn();
    const { getByRole, unmount } = render(<ResizeHandle onResize={onResize} />);
    fireEvent.pointerDown(getByRole('separator'), { clientX: 100 });
    unmount();
    fireEvent.pointerMove(document, { clientX: 200 });
    expect(onResize).not.toHaveBeenCalled();
    expect(document.body).not.toHaveClass('col-resizing');
  });
});

describe('ResizeHandle · window-limited width (limit)', () => {
  // The sidebar is shown at 260 (squeezed by a narrow window); its saved width is 450.
  beforeEach(() => localStorage.setItem('af.sidebarWidth', '450'));

  it('a click without moving keeps the saved width', () => {
    const onResize = vi.fn();
    const { getByRole } = render(<ResizeHandle onResize={onResize} limit={300} />);
    const sep = getByRole('separator');
    fireEvent.pointerDown(sep, { clientX: 100 });
    fireEvent.pointerUp(document, { clientX: 100 });
    expect(onResize).not.toHaveBeenCalled();
    expect(localStorage.getItem('af.sidebarWidth')).toBe('450');
  });

  it('drag and arrows stop at the limit; End and double-click save the full-size values', () => {
    const onResize = vi.fn();
    const { getByRole } = render(<ResizeHandle onResize={onResize} limit={300} />);
    const sep = getByRole('separator');
    expect(sep).toHaveAttribute('aria-valuemax', '300');
    fireEvent.pointerDown(sep, { clientX: 100 });
    fireEvent.pointerMove(document, { clientX: 400 });
    expect(onResize).toHaveBeenLastCalledWith(300);
    fireEvent.pointerUp(document, { clientX: 400 });
    fireEvent.keyDown(sep, { key: 'ArrowRight', shiftKey: true });
    expect(onResize).toHaveBeenLastCalledWith(300);
    fireEvent.keyDown(sep, { key: 'End' });
    expect(localStorage.getItem('af.sidebarWidth')).toBe('500');
    fireEvent.doubleClick(sep);
    expect(localStorage.getItem('af.sidebarWidth')).toBe('260');
  });
});
