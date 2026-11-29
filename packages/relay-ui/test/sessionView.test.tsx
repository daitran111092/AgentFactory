// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { SessionView } from '../src/components/SessionView.tsx';
import { createStore } from '../src/store.ts';

afterEach(cleanup);
vi.mock('../src/cache.ts', () => ({ saveSession: () => Promise.resolve() }));

function setup(state = 'idle') {
  const store = createStore();
  store.applyServer({ t: 'snapshot', sessions: [{ id: 's1', title: 'Fix relay', state, cwd: '/x' } as any], interactions: [], lastSeq: 0, bridgeOnline: true });
  store.applyServer({ t: 'history', reqId: 's1', sessionId: 's1', events: [
    { t: 'message.user', sessionId: 's1', text: 'hello', seq: 1 } as any,
    { t: 'turn.finished', sessionId: 's1', seq: 2 } as any,
    { t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'Done **bold** and `code`', seq: 3 } as any,
  ] });
  const api = { send: vi.fn(), close: vi.fn() } as any;
  const onBack = vi.fn();
  render(<SessionView store={store} api={api} sessionId="s1" onBack={onBack} />);
  return { api, onBack };
}

describe('SessionView', () => {
  it('shows the session title and only message events, assistant text as markdown', () => {
    setup();
    expect(screen.getByText('Fix relay')).toBeInTheDocument();
    expect(screen.getByText('hello')).toBeInTheDocument();
    expect(screen.getByText('bold').tagName).toBe('STRONG');
    expect(screen.getByText('code').tagName).toBe('CODE');
    expect(document.querySelectorAll('.msg')).toHaveLength(2);
  });
  it('renders markdown images as a link, never loads them', () => {
    const store = createStore();
    store.applyServer({ t: 'snapshot', sessions: [{ id: 's1', title: 'T', state: 'idle', cwd: '/x' } as any], interactions: [], lastSeq: 0, bridgeOnline: true });
    store.applyServer({ t: 'history', reqId: 's1', sessionId: 's1', hasMore: false, events: [
      { t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'see ![secret chart](https://evil.example/x.png?d=leak) and ![](https://evil.example/y.png)', seq: 1 } as any,
    ] });
    render(<SessionView store={store} api={{ send: vi.fn(), close: vi.fn() } as any} sessionId="s1" onBack={vi.fn()} />);
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText('secret chart').closest('a')).toHaveAttribute('href', 'https://evil.example/x.png?d=leak');
    expect(screen.getByText('https://evil.example/y.png').closest('a')).toHaveAttribute('href', 'https://evil.example/y.png');
  });
  it('question cards are locked until the list is synced', () => {
    const store = createStore();
    store.applyCached({ sessions: [{ id: 's1', title: 'T', state: 'waiting', cwd: '/x' } as any], projects: [], groups: [],
      interactions: [{ id: 'i1', sessionId: 's1', kind: 'permission', payload: { kind: 'permission', toolName: 'Bash', input: {}, toolUseId: null } } as any] });
    const api = { send: vi.fn(), close: vi.fn() } as any;
    render(<SessionView store={store} api={api} sessionId="s1" onBack={vi.fn()} />);
    fireEvent.click(screen.getByText(/^Yes$/));
    expect(api.send.mock.calls.map((c: any[]) => c[0].t)).not.toContain('answer');
  });
  it('shows a working line while the session runs', () => {
    setup('running');
    expect(document.querySelector('.working')).toHaveTextContent('Running');
  });
  it('asks for history on open and sends prompts', () => {
    const { api } = setup();
    expect(api.send).toHaveBeenCalledWith({ t: 'getHistory', reqId: 's1', sessionId: 's1', limit: 10 });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'go' } });
    fireEvent.click(screen.getByText(/send/i));
    expect(api.send).toHaveBeenCalledWith({ t: 'sendMessage', sessionId: 's1', text: 'go' });
  });
  it('back button returns to the list', () => {
    const { onBack } = setup();
    fireEvent.click(screen.getByLabelText('Back'));
    expect(onBack).toHaveBeenCalled();
  });

  describe('stop button', () => {
    it('a running synced session shows Stop and a click interrupts once', () => {
      const { api } = setup('running');
      const b = screen.getByRole('button', { name: 'Stop' });
      fireEvent.click(b); fireEvent.click(b);
      expect(api.send.mock.calls.filter((c: any[]) => c[0].t === 'interrupt')).toEqual([[{ t: 'interrupt', sessionId: 's1' }]]);
      expect(b).toBeDisabled();
    });
    it('stays disabled until the state changes', () => {
      const store = createStore();
      const snap = (state: string) => store.applyServer({ t: 'snapshot', sessions: [{ id: 's1', title: 'T', state, cwd: '/x' } as any], interactions: [], lastSeq: 0, bridgeOnline: true });
      snap('running');
      const api = { send: vi.fn(), close: vi.fn() } as any;
      const el = () => <SessionView store={store} api={api} sessionId="s1" onBack={vi.fn()} />;
      const { rerender } = render(el());
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
      rerender(el());
      expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled();
      snap('idle'); rerender(el()); snap('running'); rerender(el());
      expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled();
    });
    it('an idle session shows no Stop', () => {
      setup('idle');
      expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    });
    it('a running session from the cache shows Stop disabled', () => {
      const store = createStore();
      store.applyCached({ sessions: [{ id: 's1', title: 'T', state: 'running', cwd: '/x' } as any], interactions: [], projects: [], groups: [] } as any);
      const api = { send: vi.fn(), close: vi.fn() } as any;
      render(<SessionView store={store} api={api} sessionId="s1" onBack={vi.fn()} />);
      const b = screen.getByRole('button', { name: 'Stop' });
      expect(b).toBeDisabled();
      fireEvent.click(b);
      expect(api.send.mock.calls.some((c: any[]) => c[0].t === 'interrupt')).toBe(false);
    });
    it('is disabled without an api', () => {
      const store = createStore();
      store.applyServer({ t: 'snapshot', sessions: [{ id: 's1', title: 'T', state: 'running', cwd: '/x' } as any], interactions: [], lastSeq: 0, bridgeOnline: true });
      render(<SessionView store={store} api={null} sessionId="s1" onBack={vi.fn()} />);
      expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled();
    });
  });

  describe('paging', () => {
    function paged(hasMore: boolean) {
      const store = createStore();
      store.applyServer({ t: 'snapshot', sessions: [{ id: 's1', title: 'T', state: 'idle', cwd: '/x' } as any], interactions: [], lastSeq: 0, bridgeOnline: true });
      store.applyServer({ t: 'history', reqId: 's1', sessionId: 's1', hasMore, events: [
        { t: 'message.user', sessionId: 's1', text: 'five', seq: 5 } as any,
        { t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'six', seq: 6 } as any,
      ] });
      const api = { send: vi.fn(), close: vi.fn() } as any;
      const el = () => <SessionView store={store} api={api} sessionId="s1" onBack={vi.fn()} />;
      const { rerender } = render(el());
      const again = () => rerender(el());
      const box = document.querySelector('.messages') as HTMLElement;
      const toTop = () => { box.scrollTop = 0; fireEvent.scroll(box); };
      const olderCalls = () => api.send.mock.calls.map((c: any[]) => c[0]).filter((m: any) => m.beforeSeq !== undefined);
      return { api, toTop, olderCalls, store, again, box };
    }
    it('scrolling to the top loads the 10 before the oldest shown', () => {
      const { toTop, olderCalls } = paged(true);
      toTop();
      expect(olderCalls()).toEqual([{ t: 'getHistory', reqId: expect.any(String), sessionId: 's1', beforeSeq: 5, limit: 10 }]);
      expect(screen.getByText('Loading…')).toBeInTheDocument();
    });
    it('loads older once while a page is pending', () => {
      const { toTop, olderCalls } = paged(true);
      toTop(); toTop();
      expect(olderCalls()).toHaveLength(1);
    });
    it('short history shows the top line', () => {
      const { toTop, olderCalls } = paged(false);
      expect(screen.getByText('Start of conversation')).toBeInTheDocument();
      toTop();
      expect(olderCalls()).toHaveLength(0);
    });
    it('an error reply ends the pending load so the next scroll-top retries', () => {
      const { toTop, olderCalls, store, again } = paged(true);
      toTop();
      store.applyServer({ t: 'error', message: 'Mac offline', reqId: 's1:5' }); again();
      expect(screen.queryByText('Loading…')).toBeNull();
      toTop();
      expect(olderCalls()).toHaveLength(2);
    });
    it('a live message does not pull a reader of old messages to the bottom', () => {
      const { store, again, box } = paged(true);
      Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 2000 });
      Object.defineProperty(box, 'clientHeight', { configurable: true, value: 500 });
      box.scrollTop = 300; fireEvent.scroll(box);
      store.applyServer({ t: 'event', event: { t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'live', seq: 30, at: '' } as any }); again();
      expect(box.scrollTop).toBe(300);
    });
    it('a first page shorter than the screen loads the next page by itself', () => {
      const ch = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
      const sh = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 700 });
      Object.defineProperty(Element.prototype, 'scrollHeight', { configurable: true, get: () => 300 });
      try {
        const { olderCalls } = paged(true);
        expect(olderCalls()).toEqual([expect.objectContaining({ beforeSeq: 5, limit: 10 })]);
      } finally {
        if (ch) Object.defineProperty(HTMLElement.prototype, 'clientHeight', ch);
        if (sh) Object.defineProperty(Element.prototype, 'scrollHeight', sh);
      }
    });
    it('a page request with no reply at all gives up after 15 s', () => {
      vi.useFakeTimers();
      try {
        const { toTop, olderCalls } = paged(true);
        toTop();
        act(() => { vi.advanceTimersByTime(15_000); });
        expect(screen.queryByText('Loading…')).toBeNull();
        toTop();
        expect(olderCalls()).toHaveLength(2);
      } finally { vi.useRealTimers(); }
    });
  });
});
