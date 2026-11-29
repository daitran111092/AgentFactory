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

  it('dragging (mousedown -> mousemove -> mouseup) calls onResize with clamped new width', () => {
    const onResize = vi.fn();
    const { container } = render(<ResizeHandle onResize={onResize} />);
    const handle = container.querySelector('.resize-handle')!;

    // Start drag at x=100
    fireEvent.mouseDown(handle, { clientX: 100 });
    // Move right by 40px (260 + 40 = 300)
    fireEvent.mouseMove(document, { clientX: 140 });
    expect(onResize).toHaveBeenCalledWith(300);

    // Move left past minimum (260 - 100 = 160, clamped to 200)
    fireEvent.mouseMove(document, { clientX: 0 });
    expect(onResize).toHaveBeenCalledWith(200);

    // Move right past maximum (260 + 300 = 560, clamped to 500)
    fireEvent.mouseMove(document, { clientX: 400 });
    expect(onResize).toHaveBeenCalledWith(500);
  });

  it('mouseup saves the final width to localStorage', () => {
    const onResize = vi.fn();
    const { container } = render(<ResizeHandle onResize={onResize} />);
    const handle = container.querySelector('.resize-handle')!;

    fireEvent.mouseDown(handle, { clientX: 100 });
    fireEvent.mouseMove(document, { clientX: 160 }); // 260 + 60 = 320
    fireEvent.mouseUp(document, { clientX: 160 });

    expect(localStorage.getItem('af.sidebarWidth')).toBe('320');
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
    fireEvent.mouseDown(handle, { clientX: 500 });
    fireEvent.mouseMove(document, { clientX: 450 });
    expect(onResize).toHaveBeenLastCalledWith(470);
    fireEvent.mouseMove(document, { clientX: 0 });
    expect(onResize).toHaveBeenLastCalledWith(600);
    fireEvent.mouseUp(document, { clientX: 900 });
    expect(onResize).toHaveBeenLastCalledWith(300);
    expect(localStorage.getItem('k.w')).toBe('300');
    expect(localStorage.getItem('af.sidebarWidth')).toBeNull();
  });
});
