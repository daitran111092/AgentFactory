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
  it('shows a working line while the session runs', () => {
    setup('running');
    expect(screen.getByText(/đang chạy/i)).toBeInTheDocument();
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
      expect(screen.getByText('Đang tải…')).toBeInTheDocument();
    });
    it('loads older once while a page is pending', () => {
      const { toTop, olderCalls } = paged(true);
      toTop(); toTop();
      expect(olderCalls()).toHaveLength(1);
    });
    it('short history shows the top line', () => {
      const { toTop, olderCalls } = paged(false);
      expect(screen.getByText('Đầu cuộc trò chuyện')).toBeInTheDocument();
      toTop();
      expect(olderCalls()).toHaveLength(0);
    });
    it('an error reply ends the pending load so the next scroll-top retries', () => {
      const { toTop, olderCalls, store, again } = paged(true);
      toTop();
      store.applyServer({ t: 'error', message: 'Mac offline', reqId: 's1:5' }); again();
      expect(screen.queryByText('Đang tải…')).toBeNull();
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
        expect(screen.queryByText('Đang tải…')).toBeNull();
        toTop();
        expect(olderCalls()).toHaveLength(2);
      } finally { vi.useRealTimers(); }
    });
  });
});
