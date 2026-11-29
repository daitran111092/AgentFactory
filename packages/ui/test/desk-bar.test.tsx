// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';

vi.mock('../src/state/connection.ts', () => ({ connect: () => () => {}, loadSession: () => Promise.resolve() }));
vi.mock('../src/line/draw.ts', async (orig) => ({ ...(await orig<typeof import('../src/line/draw.ts')>()), drawScene: vi.fn() }));
vi.mock('../src/components/RightColumn.tsx', () => ({ RightColumn: () => <aside /> }));

import { App } from '../src/App.tsx';
import { DeskBar } from '../src/components/DeskBar.tsx';
import { store } from '../src/state/store.ts';
import { initialNav, nav } from '../src/state/nav.ts';
import { activeDesk, defaultDesks, desks, newDesk, openInFocused } from '../src/state/desks.ts';
import { installCanvasStubs } from './helpers/canvas.ts';
import { session, slice, uiState } from './helpers/world.ts';

beforeEach(() => {
  installCanvasStubs();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: true, status: 200, json: async () => (String(url).includes('/roots') ? { roots: [] } : []) })));
  localStorage.clear();
  desks.replace(defaultDesks());
  nav.replace(initialNav());
  store.set(() => uiState({ slices: [slice('P:SLICE-main')], sessions: ['s1', 's2'].map((id) => session(id, { title: `T-${id}` })) }));
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const tabs = () => screen.getAllByTestId('desk-tab');
const labels = () => tabs().map((t) => t.textContent?.trim());

describe('DeskBar', () => {
  it('one Desk: one tab, no close button', () => {
    render(<DeskBar />);
    expect(screen.getByRole('tablist')).toBeInTheDocument();
    expect(tabs()).toHaveLength(1);
    expect(tabs()[0]).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('button', { name: /Close desk/ })).toBeNull();
  });

  it('+ adds a Desk and selects it', () => {
    render(<DeskBar />);
    fireEvent.click(screen.getByTestId('desk-new'));
    expect(tabs()).toHaveLength(2);
    expect(tabs()[1]).toHaveAttribute('aria-selected', 'true');
    expect(tabs()[0]).toHaveAttribute('aria-selected', 'false');
  });

  it('title follows the first pane session, else "New desk"', () => {
    render(<DeskBar />);
    expect(labels()).toEqual(['New desk']);
    act(() => desks.set((s) => openInFocused(s, 's1')));
    expect(labels()).toEqual(['T-s1']);
  });

  it('double-click renames; Esc cancels; empty reverts to automatic', () => {
    render(<DeskBar />);
    fireEvent.doubleClick(tabs()[0]);
    let input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'ALPHA' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(labels()).toEqual(['ALPHA']);

    fireEvent.doubleClick(tabs()[0]);
    input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'zzz' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(labels()).toEqual(['ALPHA']);

    fireEvent.doubleClick(tabs()[0]);
    input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(labels()).toEqual(['New desk']);
  });

  it('close on the active Desk selects a neighbour and leaves sessions alone', () => {
    desks.set((s) => openInFocused(s, 's1'));
    desks.set(newDesk);
    render(<DeskBar />);
    expect(tabs()).toHaveLength(2);
    fireEvent.click(within(tabs()[1]).getByRole('button', { name: /Close desk/ }));
    expect(tabs()).toHaveLength(1);
    expect(tabs()[0]).toHaveAttribute('aria-selected', 'true');
    expect(activeDesk(desks.get()).panes[0].session).toBe('s1');
    expect(Object.keys(store.get().sessions)).toEqual(['s1', 's2']);
  });
});

describe('App: Desks', () => {
  const ctrl = (key: string, init: KeyboardEventInit = {}, target: Element | Window = window) =>
    fireEvent.keyDown(target, { key, ctrlKey: true, ...init });

  it('Ctrl+2 switches to Desk 2; switching unmounts Desk 1 panes', () => {
    desks.set((s) => openInFocused(s, 's1'));
    desks.set(newDesk);
    desks.set((s) => ({ ...s, activeId: s.desks[0].id }));
    render(<App />);
    expect(screen.getAllByTestId('chat-title').map((e) => e.textContent)).toEqual(['T-s1']);
    ctrl('2');
    expect(desks.get().activeId).toBe(desks.get().desks[1].id);
    expect(screen.queryByTestId('chat-title')).toBeNull();
    ctrl('1');
    expect(desks.get().activeId).toBe(desks.get().desks[0].id);
    expect(screen.getByTestId('chat-title')).toHaveTextContent('T-s1');
  });

  it('is ignored inside .terminal-panel, while composing, and for a missing Desk', () => {
    desks.set(newDesk);
    desks.set((s) => ({ ...s, activeId: s.desks[0].id }));
    render(<App />);
    const first = desks.get().desks[0].id;
    const t = document.createElement('div');
    t.className = 'terminal-panel';
    document.body.appendChild(t);
    ctrl('2', {}, t);
    expect(desks.get().activeId).toBe(first);
    ctrl('2', { isComposing: true });
    expect(desks.get().activeId).toBe(first);
    ctrl('5');
    expect(desks.get().activeId).toBe(first);
    t.remove();
  });

  it('leaves Ctrl/Cmd+digit to the browser for a missing or already-active Desk (and with a single Desk)', () => {
    render(<App />);
    expect(desks.get().desks).toHaveLength(1);
    expect(ctrl('1')).toBe(true); // not prevented: single Desk, already active
    expect(ctrl('1', { ctrlKey: false, metaKey: true })).toBe(true);
    act(() => { desks.set(newDesk); }); // two Desks, Desk 2 active
    expect(ctrl('2')).toBe(true); // already active
    expect(ctrl('3', { ctrlKey: false, metaKey: true })).toBe(true); // no Desk 3
    expect(ctrl('1', { ctrlKey: false, metaKey: true })).toBe(false); // a real switch is prevented
    expect(desks.get().activeId).toBe(desks.get().desks[0].id);
  });
});
