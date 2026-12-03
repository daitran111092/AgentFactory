// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act, waitFor, within } from '@testing-library/react';

vi.mock('../src/state/connection.ts', () => ({ connect: () => () => {}, loadSession: () => Promise.resolve() }));
vi.mock('../src/line/draw.ts', async (orig) => ({ ...(await orig<typeof import('../src/line/draw.ts')>()), drawScene: vi.fn() }));

import { App } from '../src/App.tsx';
import { defaultDesks, desks } from '../src/state/desks.ts';
import { store } from '../src/state/store.ts';
import { NAV_KEY, initialNav, nav } from '../src/state/nav.ts';
import { filesStore } from '../src/files/state.ts';
import { clearQuickOpen } from '../src/files/quickOpen.ts';
import { requestOpenFile } from '../src/files/openRequest.ts';
import { installCanvasStubs } from './helpers/canvas.ts';
import { gate, project, question, session, slice, uiState, type WorldParts } from './helpers/world.ts';

const SL = 'P:SLICE-main';
beforeEach(() => {
  installCanvasStubs();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => [] })));
  localStorage.clear();
  desks.replace(defaultDesks());
  nav.replace(initialNav());
  // jsdom has no scrollIntoView (ChatView's autoscroll effect calls it on mount).
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const seed = (parts: WorldParts = {}) => store.set(() => uiState({ slices: [slice(SL)], ...parts }));
const pressed = (id: string) => screen.getByTestId(id).getAttribute('aria-pressed');
/** Open the project row holding the session (top nodes start collapsed; reveal-current-session is a later task). */
const openTop = (name = 'Playground') => {
  if (!screen.queryByRole('navigation', { name: 'Session' })) fireEvent.click(screen.getByTestId('sidebar-toggle'));
  const h = within(screen.getByRole('navigation', { name: 'Session' })).getByRole('button', { name: new RegExp(name) });
  if (h.getAttribute('aria-expanded') === 'false') fireEvent.click(h);
};
const blur = () => (document.activeElement as HTMLElement | null)?.blur?.();

describe('App · Session panel', () => {
  it('starts hidden as a rail and toggles open/closed (spec #2)', () => {
    seed();
    render(<App />);
    const toggle = screen.getByTestId('sidebar-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-label', 'Show sessions');
    expect(toggle).toHaveTextContent('»');
    expect(screen.queryByRole('navigation', { name: 'Session' })).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByRole('navigation', { name: 'Session' })).toBeInTheDocument();
    const hide = screen.getByTestId('sidebar-toggle');
    expect(hide).toHaveAttribute('aria-expanded', 'true');
    expect(hide).toHaveAttribute('aria-label', 'Hide sessions');
    expect(hide).toHaveTextContent('«');
    expect(hide).toHaveAttribute('aria-controls', 'sidebar');
    fireEvent.click(hide);
    expect(screen.queryByRole('navigation', { name: 'Session' })).toBeNull();
  });

  it('the layout gives the rail 36px and the open panel its saved width', () => {
    seed();
    const { container } = render(<App />);
    const layout = container.querySelector('.layout') as HTMLElement;
    expect(layout.style.gridTemplateColumns.startsWith('36px')).toBe(true);
    fireEvent.click(screen.getByTestId('sidebar-toggle'));
    expect(layout.style.gridTemplateColumns.startsWith('260px')).toBe(true);
  });
  it('keeps keyboard focus on the toggle across show/hide (F2)', () => {
    seed();
    render(<App />);
    const show = screen.getByTestId('sidebar-toggle');
    show.focus();
    fireEvent.click(show);
    const hide = screen.getByTestId('sidebar-toggle');
    expect(hide).toHaveAttribute('aria-label', 'Hide sessions');
    expect(document.activeElement).toBe(hide);
    fireEvent.click(hide);
    const again = screen.getByTestId('sidebar-toggle');
    expect(again).toHaveAttribute('aria-label', 'Show sessions');
    expect(document.activeElement).toBe(again);
  });

  it('does not steal focus on first render (F2)', () => {
    seed();
    render(<App />);
    expect(document.activeElement).not.toBe(screen.getByTestId('sidebar-toggle'));
  });
});

describe('App · pending questions cue (F4)', () => {
  it('is hidden with nothing pending', () => {
    seed({ sessions: [session('s1')] });
    render(<App />);
    expect(screen.queryByTestId('pending-open')).toBeNull();
  });

  it('shows the count with a Vietnamese label', () => {
    seed({ sessions: [session('s1'), session('s2')], interactions: [question('q1', 's1'), question('q2', 's2')] });
    render(<App />);
    const b = screen.getByTestId('pending-open');
    expect(b).toHaveTextContent('❓ 2');
    expect(b).toHaveAttribute('aria-label', '2 questions waiting');
  });

  it('opens the chat of the oldest asking session', () => {
    seed({
      sessions: [session('s1', { title: 'newer asker' }), session('s2', { title: 'older asker' })],
      interactions: [question('q1', 's1', 'A?', { createdAt: '2026-09-28T11:00:00Z' }), question('q2', 's2', 'B?', { createdAt: '2026-09-28T10:00:00Z' })],
    });
    nav.replace({ ...initialNav(), mode: 'files' });
    render(<App />);
    fireEvent.click(screen.getByTestId('pending-open'));
    expect(pressed('mode-chat')).toBe('true');
    expect(screen.getByTestId('chat-title')).toHaveTextContent('older asker');
  });

  it('a session-less gate shows no ❓ and leaves the document title alone', () => {
    seed({ slices: [slice(SL)], interactions: [gate('g1', SL)] });
    render(<App />);
    expect(screen.queryByTestId('pending-open')).toBeNull();
    expect(document.title).toBe('Agent Factory');
  });

  it('counts only interactions whose session exists', () => {
    seed({ sessions: [session('s1')], interactions: [question('q1', 's1'), question('q2', 'ghost'), gate('g1', SL)] });
    render(<App />);
    expect(screen.getByTestId('pending-open')).toHaveTextContent('❓ 1');
    expect(document.title).toBe('(1) Agent Factory');
  });
});

describe('App · modes', () => {
  it('the topbar has Chat and File only: no Map toggle and no Tab hint', () => {
    seed();
    render(<App />);
    expect(screen.queryByTestId('mode-map')).toBeNull();
    expect(screen.queryByTestId('map-view')).toBeNull();
    expect(screen.queryByText(/Bản đồ/)).toBeNull();
    expect(screen.getByTestId('mode-chat')).toBeInTheDocument();
    expect(screen.getByTestId('mode-files')).toBeInTheDocument();
  });

  it('opens on chat ("+ Mới") whether or not a project is visible', () => {
    seed();
    const { unmount } = render(<App />);
    expect(pressed('mode-chat')).toBe('true');
    unmount();
    seed({ projects: [project({ visible: false })] });
    render(<App />);
    expect(pressed('mode-chat')).toBe('true');
    expect(screen.getByRole('heading', { name: 'New session' })).toBeInTheDocument();
  });

  it('a saved mode:map (the removed Map) renders Chat', () => {
    localStorage.setItem(NAV_KEY, JSON.stringify({ mode: 'map', focus: { projectId: 'P' } }));
    nav.replace(initialNav());
    seed();
    render(<App />);
    expect(pressed('mode-chat')).toBe('true');
    expect(screen.queryByTestId('mode-map')).toBeNull();
  });

  it('respects the saved mode', () => {
    localStorage.setItem(NAV_KEY, JSON.stringify({ mode: 'chat', focus: {} }));
    nav.replace(initialNav());
    seed();
    render(<App />);
    expect(pressed('mode-chat')).toBe('true');
  });

  it('Tab no longer changes the mode', () => {
    seed();
    render(<App />);
    blur();
    expect(fireEvent.keyDown(window, { key: 'Tab' })).toBe(true); // not prevented
    expect(pressed('mode-chat')).toBe('true');
    expect(nav.get().mode).toBeNull();
  });

  it('Tab inside the composer does not switch mode (Review Focus 5)', () => {
    seed();
    render(<App />);
    fireEvent.click(screen.getByTestId('mode-chat'));
    const input = screen.getByTestId('composer-input');
    input.focus();
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(pressed('mode-chat')).toBe('true');
  });

  it('Shift+Tab in the chat composer cycles the permission mode, inserts nothing and keeps Chat (Review Focus 4)', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/sessions/s1/settings')) {
        const patch = JSON.parse(String(init?.body));
        return { ok: true, status: 200, json: async () => ({ session: { ...store.get().sessions.s1, ...patch, updatedAt: '2026-09-28T10:00:01.000Z' }, appliesOnRestart: false }) };
      }
      return { ok: true, status: 200, json: async () => [] };
    });
    vi.stubGlobal('fetch', fetchMock);
    seed({ sessions: [session('s1', { updatedAt: '2026-09-28T10:00:00.000Z' })] });
    render(<App />);
    openTop();
    fireEvent.click(screen.getByTestId('session-item'));
    expect(pressed('mode-chat')).toBe('true');
    const input = screen.getByTestId('composer-input');
    fireEvent.change(input, { target: { value: 'abc' } });
    input.focus();
    expect(fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })).toBe(false); // prevented: no focus move, no tab char
    await waitFor(() => expect(screen.getByTestId('mode-select')).toHaveValue('acceptEdits'));
    expect(input).toHaveValue('abc');
    expect(document.activeElement).toBe(input);
    expect(pressed('mode-chat')).toBe('true');
    const [, init] = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/settings'))!;
    expect(init).toMatchObject({ method: 'PATCH', body: JSON.stringify({ permissionMode: 'acceptEdits' }) });
    fireEvent.keyDown(input, { key: 'Tab' }); // plain Tab inside the composer: still no mode change
    expect(pressed('mode-chat')).toBe('true');
  });
});

describe('App · session list', () => {
  it('shows a notice banner when the delete request fails (e.g. 409 still live)', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/sessions/s1') && init?.method === 'DELETE') {
        return { ok: false, status: 409, json: async () => ({ error: 'Đóng session trước khi xoá' }) };
      }
      return { ok: true, status: 200, json: async () => [] };
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('confirm', vi.fn(() => true));
    seed({ sessions: [session('s1', { title: 'still live' })] });
    render(<App />);
    fireEvent.click(screen.getByTestId('mode-chat'));
    openTop();
    fireEvent.contextMenu(screen.getByText('still live'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete session' }));
    await waitFor(() => expect(screen.getByText(/Couldn't delete session:.*Đóng session trước khi xoá/)).toBeInTheDocument());
  });

  it('right-click on a session dispatches deleteSession → calls Api.deleteSession', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/sessions/s1') && init?.method === 'DELETE') {
        return { ok: true, status: 204, json: async () => ({}) };
      }
      // Every other call — including /api/project-suggestions and /api/history — must return an
      // array, since NewSession spreads the result into a memoised list on mount (fall-back path).
      return { ok: true, status: 200, json: async () => [] };
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('confirm', vi.fn(() => true));
    seed({ sessions: [session('s1', { title: 'kill me' })] });
    render(<App />);
    fireEvent.click(screen.getByTestId('mode-chat'));
    openTop();
    fireEvent.contextMenu(screen.getByText('kill me'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete session' }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([u, init]) => String(u).endsWith('/api/sessions/s1') && (init as RequestInit)?.method === 'DELETE');
      expect(call).toBeDefined();
    });
  });

  it('when the open session is removed, App resets the view to NewSession', async () => {
    seed({ sessions: [session('s1', { title: 'temp' })] });
    render(<App />);
    fireEvent.click(screen.getByTestId('mode-chat'));
    openTop();
    fireEvent.click(screen.getByTestId('session-item'));
    expect(screen.getByTestId('chat-title')).toBeInTheDocument();
    // Simulate the WS: session.removed drops the row from state.
    act(() => {
      store.set((s) => {
        const { s1: _gone, ...rest } = s.sessions;
        return { ...s, sessions: rest };
      });
    });
    await waitFor(() => expect(screen.getByRole('heading', { name: 'New session' })).toBeInTheDocument());
  });

  it('has no Inbox tab or overlay (spec #3)', () => {
    seed({ projects: [project({ visible: false })] });
    render(<App />);
    expect(screen.queryByTestId('inbox-tab')).toBeNull();
    expect(screen.queryByTestId('inbox-overlay')).toBeNull();
  });

});

describe('App · File mode and 📁 panel', () => {
  const fsFetch = vi.fn(async (url: string) => {
    const body = url.startsWith('/api/fs/roots')
      ? { roots: [{ path: '/p', label: 'p', kind: 'cwd', exists: true }], recent: null, recentFile: null }
      : url.startsWith('/api/fs/list') ? { entries: [] }
      : url.startsWith('/api/fs/files') ? { files: ['a.ts'], truncated: false }
      : url.startsWith('/api/projects/pick-folder') ? { root: '/p/demo' } : [];
    return { ok: true, status: 200, json: async () => body };
  });
  beforeEach(() => {
    vi.stubGlobal('fetch', fsFetch);
    vi.stubGlobal('WebSocket', class { readyState = 0; send() {} close() {} });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    filesStore.set(() => ({ byRoot: {}, rootFor: {} }));
    clearQuickOpen();
  });

  it('mode-files shows the full FilesPane; Tab (focus on body) keeps File mode', () => {
    seed();
    render(<App />);
    fireEvent.click(screen.getByTestId('mode-files'));
    expect(pressed('mode-files')).toBe('true');
    expect(screen.getByTestId('files-pane-full')).toBeInTheDocument();
    blur();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(pressed('mode-files')).toBe('true');
    expect(nav.get().mode).toBe('files');
  });

  it('the topbar has no notifications button; Terminal is icon-only', () => {
    seed();
    render(<App />);
    expect(screen.queryByText(/notifications/i)).toBeNull();
    expect(screen.getByTestId('terminal-toggle')).toHaveTextContent('');
    expect(screen.getByTestId('terminal-toggle').querySelector('svg')).not.toBeNull();
    expect(screen.getByTestId('terminal-toggle')).toHaveAccessibleName('Terminal');
    expect(screen.getByTestId('files-split-toggle').querySelector('svg')).not.toBeNull();
  });
  describe('Chat | File split', () => {
    it('📁 shows the files panel beside the chat; pressing it again hides it; the choice is remembered', () => {
      seed();
      const { unmount } = render(<App />);
      fireEvent.click(screen.getByTestId('mode-chat'));
      expect(pressed('files-split-toggle')).toBe('false');
      expect(screen.queryByTestId('chat-split-files')).toBeNull();
      fireEvent.click(screen.getByTestId('files-split-toggle'));
      expect(pressed('files-split-toggle')).toBe('true');
      expect(pressed('mode-chat')).toBe('true');
      const panel = screen.getByTestId('chat-split-files');
      expect(within(panel).getByTestId('files-pane-full')).toBeInTheDocument();
      expect(within(panel).getByRole('separator', { name: /Resize files panel/ })).toBeInTheDocument();
      expect(document.querySelector('.chat-split-chat .desk-panes')).not.toBeNull();
      // The tasks column starts as a rail while the split is on (the files need the room).
      expect(screen.getByTestId('right-rail')).toBeInTheDocument();
      expect(screen.queryByTestId('right-col')).toBeNull();
      expect(localStorage.getItem('af.filesSplit')).toBe('1');
      unmount();
      render(<App />);
      expect(screen.getByTestId('chat-split-files')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('files-split-toggle'));
      expect(screen.queryByTestId('chat-split-files')).toBeNull();
      expect(localStorage.getItem('af.filesSplit')).toBe('0');
    });

    it('the tasks column rail: expand / collapse is remembered apart for split and no split', () => {
      seed();
      const { container } = render(<App />);
      fireEvent.click(screen.getByTestId('mode-chat'));
      const layout = container.querySelector('.layout') as HTMLElement;
      expect(screen.getByTestId('right-col')).toBeInTheDocument(); // no split: full column by default
      fireEvent.click(screen.getByTestId('files-split-toggle'));
      expect(layout.style.gridTemplateColumns.endsWith(' 36px')).toBe(true);
      fireEvent.click(screen.getByTestId('rc-expand'));
      expect(screen.getByTestId('right-col')).toBeInTheDocument();
      expect(localStorage.getItem('af.rightCollapsed.split')).toBe('0');
      fireEvent.click(screen.getByTestId('files-split-toggle')); // split off: its own setting (open)
      fireEvent.click(screen.getByTestId('rc-collapse'));
      expect(screen.getByTestId('right-rail')).toBeInTheDocument();
      expect(localStorage.getItem('af.rightCollapsed')).toBe('1');
      fireEvent.click(screen.getByTestId('files-split-toggle')); // split on again: open, as chosen there
      expect(screen.getByTestId('right-col')).toBeInTheDocument();
      // A rail button opens the column on that tab.
      fireEvent.click(screen.getByTestId('rc-collapse'));
      fireEvent.click(screen.getByTestId('rc-rail-pins'));
      expect(screen.getByTestId('rc-tab-pins')).toHaveAttribute('aria-selected', 'true');
    });

    it('Ctrl/Cmd+\\ toggles the split; from File mode it goes back to Chat with the split on', () => {
      seed();
      render(<App />);
      fireEvent.click(screen.getByTestId('mode-chat'));
      expect(fireEvent.keyDown(document.body, { key: '\\', metaKey: true })).toBe(false);
      expect(screen.getByTestId('chat-split-files')).toBeInTheDocument();
      fireEvent.keyDown(document.body, { key: '\\', ctrlKey: true });
      expect(screen.queryByTestId('chat-split-files')).toBeNull();
      fireEvent.click(screen.getByTestId('mode-files'));
      fireEvent.keyDown(document.body, { key: '\\', ctrlKey: true });
      expect(pressed('mode-chat')).toBe('true');
      expect(screen.getByTestId('chat-split-files')).toBeInTheDocument();
      // History: left alone (not prevented).
      fireEvent.click(screen.getByTestId('mode-history'));
      expect(fireEvent.keyDown(document.body, { key: '\\', ctrlKey: true })).toBe(true);
    });

    it('a tool card asking to show a file opens the split in Chat', () => {
      seed();
      render(<App />);
      fireEvent.click(screen.getByTestId('mode-history'));
      act(() => requestOpenFile('S1', '/p/a.ts'));
      expect(pressed('mode-chat')).toBe('true');
      expect(screen.getByTestId('chat-split-files')).toBeInTheDocument();
    });

    it('from File mode 📁 goes back to Chat with the split on; History has no toggle', () => {
      seed();
      render(<App />);
      fireEvent.click(screen.getByTestId('mode-files'));
      expect(pressed('files-split-toggle')).toBe('false');
      fireEvent.click(screen.getByTestId('files-split-toggle'));
      expect(pressed('mode-chat')).toBe('true');
      expect(screen.getByTestId('chat-split-files')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('mode-history'));
      expect(screen.queryByTestId('files-split-toggle')).toBeNull();
    });

    it('Ctrl+P with the split open stays in Chat and opens the box in the files panel', async () => {
      filesStore.set(() => ({ byRoot: {}, rootFor: { none: '/p' } }));
      seed();
      render(<App />);
      fireEvent.click(screen.getByTestId('mode-chat'));
      fireEvent.click(screen.getByTestId('files-split-toggle'));
      expect(fireEvent.keyDown(document.activeElement ?? window, { key: 'p', ctrlKey: true })).toBe(false);
      expect(pressed('mode-chat')).toBe('true');
      expect(await within(screen.getByTestId('chat-split-files')).findByTestId('quick-open')).toBeInTheDocument();
    });
  });
  describe('Ctrl/Cmd+P quick open', () => {
    const ctrlP = (o: object = { ctrlKey: true }) => fireEvent.keyDown(document.activeElement ?? window, { key: 'p', ...o });
    beforeEach(() => filesStore.set(() => ({ byRoot: {}, rootFor: { none: '/p' } })));

    it('Chat: switches to File mode and opens the box, and blocks the print dialog', async () => {
      seed();
      render(<App />);
      fireEvent.click(screen.getByTestId('mode-chat'));
      expect(ctrlP()).toBe(false); // defaultPrevented
      expect(pressed('mode-files')).toBe('true');
      expect(screen.getByTestId('files-pane-full')).toBeInTheDocument();
      expect(await screen.findByTestId('quick-open')).toBeInTheDocument();
    });

    it('File mode: stays in File mode and opens the box (Cmd+P too)', async () => {
      seed();
      render(<App />);
      fireEvent.click(screen.getByTestId('mode-files'));
      expect(ctrlP({ metaKey: true })).toBe(false);
      expect(pressed('mode-files')).toBe('true');
      expect(await screen.findByTestId('quick-open')).toBeInTheDocument();
    });

    it('works with focus in a textarea; Shift/Alt variants are left alone', async () => {
      seed();
      render(<App />);
      fireEvent.click(screen.getByTestId('mode-chat'));
      const ta = document.body.appendChild(document.createElement('textarea'));
      ta.focus();
      expect(ctrlP({ ctrlKey: true, shiftKey: true })).toBe(true);
      expect(ctrlP({ ctrlKey: true, altKey: true })).toBe(true);
      expect(pressed('mode-chat')).toBe('true');
      expect(ctrlP({ ctrlKey: true, key: 'P' })).toBe(false);
      expect(await screen.findByTestId('quick-open')).toBeInTheDocument();
      ta.remove();
    });

    it('inside the terminal panel Ctrl+P is left to the shell (not prevented, no box)', () => {
      seed();
      render(<App />);
      fireEvent.click(screen.getByTestId('mode-chat'));
      const ta = screen.getByTestId('terminal-panel').appendChild(document.createElement('textarea'));
      ta.focus();
      expect(fireEvent.keyDown(ta, { key: 'p', ctrlKey: true })).toBe(true);
      expect(pressed('mode-chat')).toBe('true');
      expect(screen.queryByTestId('quick-open')).toBeNull();
      ta.remove();
    });

    it('Cmd+P inside the terminal panel still opens the box (only Ctrl is the shell\'s)', async () => {
      seed();
      render(<App />);
      fireEvent.click(screen.getByTestId('mode-chat'));
      const ta = screen.getByTestId('terminal-panel').appendChild(document.createElement('textarea'));
      ta.focus();
      expect(fireEvent.keyDown(ta, { key: 'p', metaKey: true })).toBe(false);
      expect(pressed('mode-files')).toBe('true');
      expect(await screen.findByTestId('quick-open')).toBeInTheDocument();
      ta.remove();
    });

    it('while the Add-project dialog is open: no box, but the print dialog is still blocked', async () => {
      seed();
      render(<App />);
      if (!screen.queryByRole('navigation', { name: 'Session' })) fireEvent.click(screen.getByTestId('sidebar-toggle'));
      fireEvent.click(screen.getByTestId('add-project'));
      await waitFor(() => expect(screen.getByLabelText('Name:')).toHaveValue('demo'));
      expect(ctrlP()).toBe(false);
      expect(ctrlP({ metaKey: true })).toBe(false);
      expect(pressed('mode-chat')).toBe('true');
      expect(screen.queryByTestId('quick-open')).toBeNull();
    });

    it('is ignored while an IME composition is in progress', () => {
      seed();
      render(<App />);
      expect(ctrlP({ ctrlKey: true, isComposing: true })).toBe(true);
      expect(pressed('mode-chat')).toBe('true');
      expect(screen.queryByTestId('quick-open')).toBeNull();
    });
  });
});

describe('App · right column', () => {
  it('shows in Chat and is absent in File mode', () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: true, status: 200, json: async () => (/\/api\/projects(\?|$)/.test(String(url)) ? [] : { entries: [], truncated: false }) })));
    seed();
    render(<App />);
    expect(screen.getByTestId('right-col')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mode-files'));
    expect(screen.queryByTestId('right-col')).toBeNull();
  });
});
