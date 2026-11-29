// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act, fireEvent, screen } from '@testing-library/react';

vi.mock('../src/state/connection.ts', () => ({ connect: () => () => {}, loadSession: () => Promise.resolve() }));
vi.mock('../src/line/draw.ts', async (orig) => ({ ...(await orig<typeof import('../src/line/draw.ts')>()), drawScene: vi.fn() }));

import { App } from '../src/App.tsx';
import { defaultDesks, desks } from '../src/state/desks.ts';
import { store } from '../src/state/store.ts';
import { initialNav, nav } from '../src/state/nav.ts';
import { installCanvasStubs } from './helpers/canvas.ts';
import { session, slice, uiState } from './helpers/world.ts';

let fetchMock: ReturnType<typeof vi.fn>;
const reports = () => fetchMock.mock.calls.filter(([url]) => url === '/api/presence').map(([, init]) => JSON.parse(init.body));
const lastReport = () => reports()[reports().length - 1];

beforeEach(() => {
  installCanvasStubs();
  fetchMock = vi.fn(async (url: string) => ({ ok: true, status: 200, json: async () => (String(url).includes('/roots') ? { roots: [] } : []) }));
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  localStorage.clear();
  desks.replace(defaultDesks());
  nav.replace(initialNav());
  Element.prototype.scrollIntoView = vi.fn();
  store.set(() => uiState({ slices: [slice('P:SLICE-main')], sessions: [session('s1'), session('s2')] }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); history.replaceState(null, '', location.pathname); });

const openViaHash = (id: string) => act(() => {
  location.hash = `#session=${id}`;
  window.dispatchEvent(new HashChangeEvent('hashchange'));
});

describe('App · presence', () => {
  it('reports no session on start, then the session opened and every switch', () => {
    render(<App />);
    expect(lastReport()).toMatchObject({ sessionId: null, focused: true });
    openViaHash('s1');
    expect(lastReport()).toMatchObject({ sessionId: 's1', focused: true });
    openViaHash('s2');
    expect(lastReport()).toMatchObject({ sessionId: 's2', focused: true });
    expect(new Set(reports().map((r) => r.clientId)).size).toBe(1);
  });

  it('reports blur/focus of the window with the open session', () => {
    render(<App />);
    openViaHash('s1');
    vi.mocked(document.hasFocus).mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(lastReport()).toMatchObject({ sessionId: 's1', focused: false });
    vi.mocked(document.hasFocus).mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(lastReport()).toMatchObject({ sessionId: 's1', focused: true });
  });

  it('File mode is not working with the chat: reports no session', () => {
    render(<App />);
    openViaHash('s1');
    fireEvent.click(screen.getByTestId('mode-files'));
    expect(lastReport()).toMatchObject({ sessionId: null });
  });

  it('re-reports when the event socket (re)connects', () => {
    render(<App />);
    openViaHash('s1');
    const n = reports().length;
    act(() => { store.set((s) => ({ ...s, connected: false })); });
    act(() => { store.set((s) => ({ ...s, connected: true })); });
    expect(reports()).toHaveLength(n + 1);
    expect(lastReport()).toMatchObject({ sessionId: 's1' });
  });
});
