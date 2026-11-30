// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';

vi.mock('../src/state/connection.ts', () => ({ connect: () => () => {}, loadSession: () => Promise.resolve() }));
vi.mock('../src/line/draw.ts', async (orig) => ({ ...(await orig<typeof import('../src/line/draw.ts')>()), drawScene: vi.fn() }));

vi.mock('../src/components/ChatView.tsx', () => ({ ChatView: ({ sessionId }: { sessionId: string }) => <div data-testid="chat" data-sid={sessionId} /> }));

import { App } from '../src/App.tsx';
import { defaultDesks, desks } from '../src/state/desks.ts';
import { store } from '../src/state/store.ts';
import { initialNav, nav } from '../src/state/nav.ts';
import { installCanvasStubs } from './helpers/canvas.ts';
import { question, session, slice, uiState } from './helpers/world.ts';

const SL = 'P:SLICE-main';
beforeEach(() => {
  vi.useFakeTimers();
  installCanvasStubs();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => [] })));
  localStorage.clear();
  desks.replace(defaultDesks());
  nav.replace(initialNav());
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const seed = (extra: Record<string, unknown> = {}) =>
  store.set(() => ({ ...uiState({ slices: [slice(SL)], sessions: [session('s1', { title: 'Alpha' }), session('s2', { title: 'Beta' })] }), ...extra }));
const rail = () => document.querySelector('.side-rail') as HTMLElement;
const cols = (c: HTMLElement) => (c.querySelector('.layout') as HTMLElement).style.gridTemplateColumns;
const ms = (n: number) => act(() => { vi.advanceTimersByTime(n); });
const peekEl = () => screen.queryByTestId('sidebar-peek');
const awaiting = (since: string) => ({ station: 'plan' as never, since, text: 't' });
const lineOf = (id: string, since: string | null) => ({ sessionId: id, mode: 'chat', units: [], workers: [], asks: [], recent: [], warning: null, updatedAt: 'x', awaiting: since ? awaiting(since) : null });

describe('sidebar hover peek', () => {
  it('hover opens an overlay after 150 ms without moving the grid column', () => {
    seed();
    const { container } = render(<App />);
    fireEvent.mouseEnter(rail());
    ms(100);
    expect(peekEl()).toBeNull();
    ms(60);
    expect(peekEl()).not.toBeNull();
    expect(screen.getByRole('navigation', { name: 'Session' })).toBeInTheDocument();
    expect(cols(container).startsWith('36px')).toBe(true);
    expect(peekEl()!.style.width).toBe('260px');
  });
  it('has exactly one sidebar-toggle in each state; peek header shows » to pin', () => {
    seed();
    render(<App />);
    expect(screen.getAllByTestId('sidebar-toggle')).toHaveLength(1);
    fireEvent.mouseEnter(rail()); ms(160);
    const t = screen.getAllByTestId('sidebar-toggle');
    expect(t).toHaveLength(1);
    expect(t[0]).toHaveTextContent('»');
    expect(t[0]).toHaveAttribute('aria-expanded', 'false');
    expect(peekEl()).toContainElement(t[0]!);
  });
  it('leaving closes it after 250 ms; re-entering the overlay cancels', () => {
    seed();
    render(<App />);
    fireEvent.mouseEnter(rail()); ms(160);
    fireEvent.mouseLeave(rail());
    ms(100);
    fireEvent.mouseEnter(peekEl()!);
    ms(400);
    expect(peekEl()).not.toBeNull();
    fireEvent.mouseLeave(peekEl()!);
    ms(240);
    expect(peekEl()).not.toBeNull();
    ms(300);
    expect(peekEl()).toBeNull();
  });
  it('slides via state classes: entering → open; re-entering while closing reverses in place', () => {
    seed();
    render(<App />);
    fireEvent.mouseEnter(rail()); ms(160);
    expect(peekEl()).not.toHaveClass('open');
    ms(40);
    expect(peekEl()).toHaveClass('open');
    fireEvent.mouseLeave(peekEl()!); ms(260);
    expect(peekEl()).toHaveClass('closing');
    const el = peekEl();
    fireEvent.mouseEnter(el!);
    expect(peekEl()).toBe(el); // same element: the transition continues, nothing remounts
    expect(peekEl()).toHaveClass('open');
    expect(peekEl()).not.toHaveClass('closing');
    ms(500);
    expect(peekEl()).not.toBeNull();
  });
  it('focus inside keeps it open', () => {
    seed();
    render(<App />);
    fireEvent.mouseEnter(rail()); ms(160);
    const btn = screen.getByTestId('sidebar-toggle');
    btn.focus();
    fireEvent.mouseLeave(peekEl()!);
    ms(1000);
    expect(peekEl()).not.toBeNull();
  });
  it('header » pins: grid column becomes the panel width, no overlay, one toggle («)', () => {
    seed();
    const { container } = render(<App />);
    fireEvent.mouseEnter(rail()); ms(160);
    fireEvent.click(screen.getByTestId('sidebar-toggle'));
    expect(cols(container).startsWith('260px')).toBe(true);
    expect(peekEl()).toBeNull();
    const t = screen.getAllByTestId('sidebar-toggle');
    expect(t).toHaveLength(1);
    expect(t[0]).toHaveTextContent('«');
  });
  it('a pending hover is cancelled when the pointer leaves before 150 ms', () => {
    seed();
    render(<App />);
    fireEvent.mouseEnter(rail()); ms(100);
    fireEvent.mouseLeave(rail()); ms(500);
    expect(peekEl()).toBeNull();
  });
  it('no peek while the panel is pinned open', () => {
    seed();
    render(<App />);
    fireEvent.click(screen.getByTestId('sidebar-toggle'));
    expect(rail()).toBeNull();
    expect(peekEl()).toBeNull();
  });
});

describe('rail waiting icons', () => {
  it('show nothing when nothing waits', () => {
    seed();
    render(<App />);
    expect(screen.queryByTestId('rail-wave')).toBeNull();
    expect(screen.queryByTestId('rail-ask')).toBeNull();
  });
  it('👋 lists titles in the tooltip and opens the longest-waiting session', () => {
    seed({ lines: { s1: lineOf('s1', '2026-10-05T10:00:00Z'), s2: lineOf('s2', '2026-10-05T09:00:00Z') } });
    render(<App />);
    const b = screen.getByTestId('rail-wave');
    expect(b).toHaveTextContent('👋');
    expect(b).not.toHaveTextContent(/\d/);
    expect(b.getAttribute('title')).toBe('Beta, Alpha');
    expect(b.getAttribute('aria-label')).toContain('Beta, Alpha');
    expect(screen.queryByTestId('rail-ask')).toBeNull();
    fireEvent.click(b);
    expect(screen.getByTestId('chat')).toHaveAttribute('data-sid', 's2');
  });
  it('💬 opens the session with the earliest pending question', () => {
    seed({ interactions: { q1: question('q1', 's1', 'x', { createdAt: '2026-10-05T10:00:00Z' }), q2: question('q2', 's2', 'x', { createdAt: '2026-10-05T08:00:00Z' }) } });
    render(<App />);
    const b = screen.getByTestId('rail-ask');
    expect(b).toHaveTextContent('💬');
    expect(b.getAttribute('title')).toBe('Beta, Alpha');
    fireEvent.click(b);
    expect(screen.getByTestId('chat')).toHaveAttribute('data-sid', 's2');
  });
});

describe('sidebar pin is remembered; the hover panel resizes too', () => {
  it('pinning from the peek survives a remount, unpinning too', () => {
    seed();
    const first = render(<App />);
    fireEvent.mouseEnter(rail()); ms(160);
    fireEvent.click(screen.getByTestId('sidebar-toggle')); // » pin
    expect(localStorage.getItem('af.sidebarPinned')).toBe('1');
    first.unmount();
    const second = render(<App />);
    expect(rail()).toBeNull();
    expect(cols(second.container).startsWith('260px')).toBe(true);
    fireEvent.click(screen.getByTestId('sidebar-toggle')); // « unpin
    expect(localStorage.getItem('af.sidebarPinned')).toBe('0');
    second.unmount();
    render(<App />);
    expect(rail()).not.toBeNull();
  });
  it('the peek overlay has a resize handle that changes (and saves) the shared sidebar width', () => {
    seed();
    render(<App />);
    fireEvent.mouseEnter(rail()); ms(160);
    const handle = peekEl()!.querySelector('.resize-handle') as HTMLElement;
    expect(handle).toHaveAttribute('role', 'separator');
    Object.defineProperty(peekEl()!, 'getBoundingClientRect', { value: () => ({ width: 260 }), configurable: true });
    fireEvent.keyDown(handle, { key: 'ArrowRight', shiftKey: true });
    expect(peekEl()!.style.width).toBe('300px');
    expect(localStorage.getItem('af.sidebarWidth')).toBe('300');
  });
});
