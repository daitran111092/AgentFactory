// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';

vi.mock('../src/state/connection.ts', () => ({ connect: () => () => {}, loadSession: () => Promise.resolve() }));
vi.mock('../src/line/draw.ts', async (orig) => ({ ...(await orig<typeof import('../src/line/draw.ts')>()), drawScene: vi.fn() }));

import { App } from '../src/App.tsx';
import { defaultDesks, desks, focusPane, openReplace } from '../src/state/desks.ts';
import { store } from '../src/state/store.ts';
import { initialNav, nav } from '../src/state/nav.ts';
import { installCanvasStubs } from './helpers/canvas.ts';
import { session, slice, uiState } from './helpers/world.ts';
import type { SessionDTO } from '@af/shared';

let fetchMock: ReturnType<typeof vi.fn>;
const archived = () => fetchMock.mock.calls
  .filter(([url, init]) => /^\/api\/sessions\/[^/]+$/.test(String(url)) && init?.method === 'PATCH')
  .map(([url, init]) => ({ id: String(url).split('/').pop(), body: JSON.parse(init.body) }));

const setup = (sessions: SessionDTO[]) => store.set(() => uiState({ slices: [slice('P:SLICE-main')], sessions }));

beforeEach(() => {
  installCanvasStubs();
  fetchMock = vi.fn(async (url: string) => ({ ok: true, status: 200, json: async () => (String(url).includes('/roots') ? { roots: [] } : []) }));
  vi.stubGlobal('fetch', fetchMock);
  localStorage.clear();
  desks.replace(defaultDesks());
  nav.replace(initialNav());
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); history.replaceState(null, '', location.pathname); });

const open = (id: string) => act(() => {
  location.hash = `#session=${id}`;
  window.dispatchEvent(new HashChangeEvent('hashchange'));
});
/** Cmd/Ctrl+click: the session takes the focused pane, so the one there leaves the Desk. */
const replace = (id: string) => act(() => desks.set((s) => openReplace(s, id)));

describe('App · Mark Done sessions go to Archived once left', () => {
  it('archives a done session when another session replaces it, not while it stays beside', () => {
    setup([session('s1', { state: 'done' }), session('s2'), session('s3')]);
    render(<App />);
    open('s1');
    open('s2'); // a new pane: s1 is still on the Desk
    expect(archived()).toEqual([]);
    act(() => desks.set((s) => focusPane(s, 0)));
    replace('s3');
    expect(archived()).toEqual([{ id: 's1', body: { archived: true } }]);
  });

  it('archives a session marked done while it was open, on leaving it', () => {
    setup([session('s1'), session('s2')]);
    render(<App />);
    open('s1');
    act(() => { store.set((s) => ({ ...s, sessions: { ...s.sessions, s1: { ...s.sessions.s1!, state: 'done' } } })); });
    expect(archived()).toEqual([]);
    replace('s2');
    expect(archived()).toEqual([{ id: 's1', body: { archived: true } }]);
  });

  it('leaves not-done and already-archived sessions alone', () => {
    setup([session('s1'), session('s2', { state: 'done', archivedAt: '2026-11-28T00:00:00Z' }), session('s3')]);
    render(<App />);
    open('s1');
    open('s2');
    open('s3');
    expect(archived()).toEqual([]);
  });
});
