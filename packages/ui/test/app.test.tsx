// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act, waitFor, within } from '@testing-library/react';

vi.mock('../src/state/connection.ts', () => ({ connect: () => () => {}, loadSession: () => Promise.resolve() }));

import { App } from '../src/App.tsx';
import { store } from '../src/state/store.ts';
import { nav } from '../src/state/nav.ts';
import { filesStore } from '../src/files/state.ts';
import { clearQuickOpen } from '../src/files/quickOpen.ts';
import { project, question, session, uiState, type WorldParts } from './helpers/world.ts';

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => [] })));
  localStorage.clear();
  nav.replace({ mode: 'chat' });
  // jsdom has no scrollIntoView (ChatView's autoscroll effect calls it on mount).
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const seed = (parts: WorldParts = {}) => store.set(() => uiState(parts));
const pressed = (id: string) => screen.getByTestId(id).getAttribute('aria-pressed');
/** Open the project row holding the session (top nodes start collapsed; reveal-current-session is a later task). */
const openTop = (name = 'my-app') => {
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
    expect(toggle).toHaveAttribute('aria-label', 'Hiện Session');
    expect(toggle).toHaveTextContent('»');
    expect(screen.queryByRole('navigation', { name: 'Session' })).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByRole('navigation', { name: 'Session' })).toBeInTheDocument();
    const hide = screen.getByTestId('sidebar-toggle');
    expect(hide).toHaveAttribute('aria-expanded', 'true');
    expect(hide).toHaveAttribute('aria-label', 'Ẩn Session');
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
    expect(hide).toHaveAttribute('aria-label', 'Ẩn Session');
    expect(document.activeElement).toBe(hide);
    fireEvent.click(hide);
    const again = screen.getByTestId('sidebar-toggle');
    expect(again).toHaveAttribute('aria-label', 'Hiện Session');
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
    expect(b).toHaveAttribute('aria-label', '2 câu hỏi đang chờ');
  });

  it('opens the chat of the oldest asking session', () => {
    seed({
      sessions: [session('s1', { title: 'newer asker' }), session('s2', { title: 'older asker' })],
      interactions: [question('q1', 's1', 'A?', { createdAt: '2026-09-28T11:00:00Z' }), question('q2', 's2', 'B?', { createdAt: '2026-09-28T10:00:00Z' })],
    });
    nav.replace({ mode: 'files' });
    render(<App />);
    fireEvent.click(screen.getByTestId('pending-open'));
    expect(pressed('mode-chat')).toBe('true');
    expect(screen.getByTestId('chat-title')).toHaveTextContent('older asker');
  });

});

describe('App · Map ⇄ Chat', () => {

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
    fireEvent.keyDown(input, { key: 'Tab' }); // plain Tab inside the composer: still no Map/Chat toggle (M3)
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
    await waitFor(() => expect(screen.getByText(/Không xoá được session:.*Đóng session trước khi xoá/)).toBeInTheDocument());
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
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Session mới' })).toBeInTheDocument());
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
      : url.startsWith('/api/fs/files') ? { files: ['a.ts'], truncated: false } : [];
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
    expect(screen.queryByTestId('map-view')).toBeNull();
    blur();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(pressed('mode-files')).toBe('true');
    expect(nav.get().mode).toBe('files');
  });

  it('📁 File opens the side panel next to the chat (Chat mode only) as a 420px column', () => {
    seed();
    const { container } = render(<App />);
    const toggle = screen.getByTestId('files-toggle');
    expect(toggle).toBeEnabled();
    expect(toggle).toHaveTextContent('📁 File');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('files-pane-panel')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Session mới' })).toBeInTheDocument();
    const layout = container.querySelector('.layout') as HTMLElement;
    expect(layout.style.gridTemplateColumns.endsWith('420px')).toBe(true);
    fireEvent.click(screen.getByTestId('mode-files'));
    expect(screen.queryByTestId('files-pane-panel')).toBeNull();
  });

  describe('Ctrl/Cmd+P quick open', () => {
    const ctrlP = (o: object = { ctrlKey: true }) => fireEvent.keyDown(document.activeElement ?? window, { key: 'p', ...o });
    beforeEach(() => filesStore.set(() => ({ byRoot: {}, rootFor: { none: '/p' } })));

    it('Chat with the 📁 panel closed: opens the panel and the box, and blocks the print dialog', async () => {
      seed();
      render(<App />);
      fireEvent.click(screen.getByTestId('mode-chat'));
      expect(screen.queryByTestId('files-pane-panel')).toBeNull();
      expect(ctrlP()).toBe(false); // defaultPrevented
      expect(screen.getByTestId('files-pane-panel')).toBeInTheDocument();
      expect(await screen.findByTestId('quick-open')).toBeInTheDocument();
      expect(pressed('mode-chat')).toBe('true');
    });

    it('works with focus in a textarea; Shift/Alt variants are left alone', async () => {
      seed();
      render(<App />);
      fireEvent.click(screen.getByTestId('mode-chat'));
      const ta = document.body.appendChild(document.createElement('textarea'));
      ta.focus();
      expect(ctrlP({ ctrlKey: true, shiftKey: true })).toBe(true);
      expect(ctrlP({ ctrlKey: true, altKey: true })).toBe(true);
      expect(screen.queryByTestId('files-pane-panel')).toBeNull();
      expect(ctrlP({ ctrlKey: true, key: 'P' })).toBe(false);
      expect(await screen.findByTestId('quick-open')).toBeInTheDocument();
      ta.remove();
    });

    it('while the Add-project dialog is open: no box, but the print dialog is still blocked', async () => {
      seed();
      render(<App />);
      if (!screen.queryByRole('navigation', { name: 'Session' })) fireEvent.click(screen.getByTestId('sidebar-toggle'));
      fireEvent.click(screen.getByTestId('add-project'));
      await waitFor(() => expect(screen.getByText('Không có gợi ý nào.')).toBeInTheDocument());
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
