// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react';

vi.mock('../src/state/connection.ts', () => ({ connect: () => () => {}, loadSession: () => Promise.resolve() }));
vi.mock('../src/line/draw.ts', async (orig) => ({ ...(await orig<typeof import('../src/line/draw.ts')>()), drawScene: vi.fn() }));
// The right column's own rendering is covered elsewhere; here we only need the session it is given.
vi.mock('../src/components/RightColumn.tsx', () => ({
  RightColumn: ({ sessionId }: { sessionId: string | null }) => <aside data-testid="right-col" data-session={sessionId ?? ''} />,
}));

import { App } from '../src/App.tsx';
import { store } from '../src/state/store.ts';
import { initialNav, nav } from '../src/state/nav.ts';
import { defaultDesks, desks, DESKS_KEY, parseDesks } from '../src/state/desks.ts';
import { paneDrafts } from '../src/state/paneDrafts.ts';
import { installCanvasStubs } from './helpers/canvas.ts';
import { session, slice, uiState } from './helpers/world.ts';
import type { SessionDTO } from '@af/shared';

let fetchMock: ReturnType<typeof vi.fn>;
const archived = () => fetchMock.mock.calls
  .filter(([url, init]) => /^\/api\/sessions\/[^/]+$/.test(String(url)) && init?.method === 'PATCH')
  .map(([url, init]) => ({ id: String(url).split('/').pop(), body: JSON.parse(init.body) }));

const SESSIONS = (): SessionDTO[] => ['s1', 's2', 's3', 's4'].map((id) => session(id, { title: `T-${id}` }));
const setup = (sessions: SessionDTO[] = SESSIONS()) => store.set(() => uiState({ slices: [slice('P:SLICE-main')], sessions }));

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

const panes = () => screen.getAllByTestId('desk-pane');
/** What each pane shows: the chat title, or 'new' for an empty pane. */
const shown = () => panes().map((p) => within(p).queryByTestId('chat-title')?.textContent ?? (within(p).queryByRole('heading', { name: 'New session' }) ? 'new' : '?'));
const focused = () => panes().findIndex((p) => p.dataset.focused === 'true');
const openSidebar = () => {
  if (!screen.queryByRole('navigation', { name: 'Session' })) fireEvent.click(screen.getByTestId('sidebar-toggle'));
  const nav = screen.getByRole('navigation', { name: 'Session' });
  const h = within(nav).getByRole('button', { name: /Playground/ });
  if (h.getAttribute('aria-expanded') === 'false') fireEvent.click(h);
};
const row = (id: string) => document.querySelector(`[data-testid="session-item"][data-session-id="${id}"]`) as HTMLElement;
const rightSession = () => screen.getByTestId('right-col').dataset.session;

describe('App · Desks', () => {
  it('plain click adds a pane; cmd+click replaces the focused pane; the rest follows the focused pane', () => {
    setup();
    render(<App />);
    expect(panes()).toHaveLength(1);
    expect(shown()).toEqual(['new']);

    openSidebar();
    fireEvent.click(row('s1'));
    expect(shown()).toEqual(['T-s1']);
    // n=1: no outline
    expect(panes()[0]).not.toHaveClass('desk-pane--focused');

    fireEvent.click(row('s2'));
    expect(shown()).toEqual(['T-s1', 'T-s2']);
    expect(focused()).toBe(1);
    expect(rightSession()).toBe('s2');

    fireEvent.mouseDown(panes()[0]);
    expect(focused()).toBe(0);
    expect(rightSession()).toBe('s1');
    fireEvent.click(row('s3'), { metaKey: true });
    expect(shown()).toEqual(['T-s3', 'T-s2']);

    fireEvent.contextMenu(row('s4'));
    fireEvent.click(within(screen.getByTestId('session-menu')).getByRole('menuitem', { name: 'Replace current pane' }));
    expect(shown()).toEqual(['T-s4', 'T-s2']);
    expect(focused()).toBe(0);

    // Cmd+click on a session already on the desk only focuses it.
    fireEvent.click(row('s2'), { metaKey: true });
    expect(shown()).toEqual(['T-s4', 'T-s2']);
    expect(focused()).toBe(1);

    // Sidebar: focused = selected, others on the desk get the lighter mark.
    expect(row('s2')).toHaveClass('sel');
    expect(row('s2')).not.toHaveClass('row--on-desk');
    expect(row('s4')).toHaveClass('row--on-desk');
    expect(row('s4')).not.toHaveClass('sel');
    expect(row('s1')).not.toHaveClass('row--on-desk');
  });

  it('plain click on a session in another desk switches to that desk', () => {
    setup();
    render(<App />);
    openSidebar();
    fireEvent.click(row('s1'));
    fireEvent.click(screen.getByTestId('desk-new'));
    expect(shown()).toEqual(['new']);
    fireEvent.click(row('s1'));
    const s = desks.get();
    expect(s.activeId).toBe(s.desks[0].id);
    expect(shown()).toEqual(['T-s1']);
    expect(s.desks[1].panes.map((p) => p.session)).toEqual([null]);
  });

  it('cmd+click on a session in another desk switches, no replace', () => {
    setup();
    render(<App />);
    openSidebar();
    fireEvent.click(row('s1'));
    fireEvent.click(screen.getByTestId('desk-new'));
    fireEvent.click(row('s2'));
    fireEvent.click(row('s1'), { metaKey: true });
    const s = desks.get();
    expect(s.activeId).toBe(s.desks[0].id);
    expect(s.desks.map((d) => d.panes.map((p) => p.session))).toEqual([['s1'], ['s2']]);
  });

  it('a full desk opens the next session in a new desk', () => {
    setup(['s1', 's2', 's3', 's4', 's5'].map((id) => session(id, { title: `T-${id}` })));
    render(<App />);
    openSidebar();
    for (const id of ['s1', 's2', 's3', 's4']) fireEvent.click(row(id));
    expect(panes()).toHaveLength(4);
    fireEvent.click(row('s5'));
    expect(screen.getAllByTestId('desk-tab')).toHaveLength(2);
    const s = desks.get();
    expect(s.activeId).toBe(s.desks[1].id);
    expect(shown()).toEqual(['T-s5']);
  });

  it('a removed session leaves an empty pane behind', () => {
    setup();
    render(<App />);
    openSidebar();
    fireEvent.click(row('s1'));
    fireEvent.click(row('s2'));
    act(() => { store.set((s) => { const { s2: _gone, ...rest } = s.sessions; return { ...s, sessions: rest }; }); });
    expect(shown()).toEqual(['T-s1', 'new']);
  });

  it('does not forget sessions before the session list has loaded', () => {
    desks.replace(parseDesks({ desks: [{ id: 'd', dir: 'row', panes: [{ id: 'p', session: 's1' }], focus: 0 }], activeId: 'd' }));
    store.set((s) => ({ ...uiState({ slices: [] }), hydrated: false }));
    render(<App />);
    expect(desks.get().desks[0].panes[0].session).toBe('s1');
    act(() => setup());
    expect(shown()).toEqual(['T-s1']);
  });

  it('archives a done session once it leaves the desk', () => {
    setup([session('s1', { state: 'done' }), session('s2'), session('s3')]);
    render(<App />);
    openSidebar();
    fireEvent.click(row('s1'));
    fireEvent.click(row('s2'));
    expect(archived()).toEqual([]);
    // Replace s1 (pane 0) with s3.
    fireEvent.mouseDown(panes()[0]);
    fireEvent.click(row('s3'), { metaKey: true });
    expect(archived()).toEqual([{ id: 's1', body: { archived: true } }]);
  });

  it('pane actions split, add and close panes; empty panes get a close bar only when split', () => {
    setup();
    render(<App />);
    // n=1 empty pane: today's NewSession, no pane bar.
    expect(screen.queryByRole('button', { name: 'Close pane' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Split right' })).toBeNull();
    openSidebar();
    fireEvent.click(row('s1'));
    fireEvent.click(within(panes()[0]).getByRole('button', { name: 'Split down' }));
    expect(shown()).toEqual(['T-s1', 'new']);
    expect(desks.get().desks[0].dir).toBe('col');
    fireEvent.click(within(panes()[1]).getByRole('button', { name: '＋ pane' }));
    expect(shown()).toEqual(['T-s1', 'new', 'new']);
    fireEvent.click(within(panes()[1]).getByRole('button', { name: 'Close pane' }));
    expect(panes()).toHaveLength(2);
    fireEvent.click(within(panes()[0]).getByRole('button', { name: 'Close pane' }));
    expect(shown()).toEqual(['new']);
  });

  it('a session created in an empty pane fills that pane', async () => {
    setup();
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/sessions' && init?.method === 'POST') {
        act(() => { store.set((s) => ({ ...s, sessions: { ...s.sessions, s9: session('s9', { title: 'T-s9' }) } })); });
        return { ok: true, status: 200, json: async () => session('s9', { title: 'T-s9' }) };
      }
      return { ok: true, status: 200, json: async () => (String(url).includes('/roots') ? { roots: [] } : []) };
    });
    render(<App />);
    openSidebar();
    fireEvent.click(row('s1'));
    fireEvent.click(within(panes()[0]).getByRole('button', { name: 'Split right' }));
    const input = within(panes()[1]).getByTestId('composer-input');
    fireEvent.change(input, { target: { value: 'hello' } });
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
    await screen.findAllByText('T-s9');
    expect(shown()).toEqual(['T-s1', 'T-s9']);
  });

  it('keeps a just-created session in its pane before the socket delivers it', async () => {
    setup();
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/sessions' && init?.method === 'POST') return { ok: true, status: 200, json: async () => session('s9', { title: 'T-s9' }) };
      return { ok: true, status: 200, json: async () => (String(url).includes('/roots') ? { roots: [] } : []) };
    });
    render(<App />);
    const input = within(panes()[0]).getByTestId('composer-input');
    fireEvent.change(input, { target: { value: 'hello' } });
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
    expect(desks.get().desks[0].panes[0].session).toBe('s9');
    act(() => { store.set((s) => ({ ...s, sessions: { ...s.sessions, s9: session('s9', { title: 'T-s9' }) } })); });
    expect(shown()).toEqual(['T-s9']);
  });

  it('drops an empty pane draft when the pane is closed', () => {
    setup();
    render(<App />);
    openSidebar();
    fireEvent.click(row('s1'));
    fireEvent.click(within(panes()[0]).getByRole('button', { name: 'Split right' }));
    const id = desks.get().desks[0].panes[1].id;
    fireEvent.change(within(panes()[1]).getByTestId('composer-input'), { target: { value: 'draft' } });
    expect(paneDrafts.get(id)?.text).toBe('draft');
    fireEvent.click(within(panes()[1]).getByRole('button', { name: 'Close pane' }));
    expect(paneDrafts.get(id)).toBeUndefined();
  });

  it('sidebar new session fills the empty focused pane, appends when all are filled', () => {
    setup();
    render(<App />);
    openSidebar();
    fireEvent.click(screen.getByRole('button', { name: '+ Session' }));
    expect(shown()).toEqual(['new']);
    expect(within(panes()[0]).getByTestId('project-root')).toHaveValue('/p');
    fireEvent.click(row('s1'));
    fireEvent.click(row('s2'));
    fireEvent.click(screen.getByRole('button', { name: '+ Session' }));
    expect(shown()).toEqual(['T-s1', 'T-s2', 'new']);
    expect(focused()).toBe(2);
    expect(within(panes()[2]).getByTestId('project-root')).toHaveValue('/p');
  });

  it('a deep link to a session in another desk switches desk', () => {
    setup();
    render(<App />);
    openSidebar();
    fireEvent.click(row('s1'));
    fireEvent.click(row('s2'));
    fireEvent.click(screen.getByTestId('desk-new'));
    act(() => { location.hash = '#session=s1'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    const s = desks.get();
    expect(s.activeId).toBe(s.desks[0].id);
    expect(shown()).toEqual(['T-s1', 'T-s2']);
    expect(focused()).toBe(0);
  });

  it('survives a reload with the same panes', () => {
    setup();
    const first = render(<App />);
    openSidebar();
    fireEvent.click(row('s1'));
    fireEvent.click(row('s2'));
    first.unmount();
    desks.replace(parseDesks(JSON.parse(localStorage.getItem(DESKS_KEY)!)));
    render(<App />);
    expect(shown()).toEqual(['T-s1', 'T-s2']);
    expect(focused()).toBe(1);
  });
});
