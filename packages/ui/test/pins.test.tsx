// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within, waitFor } from '@testing-library/react';
import type { AppEvent, PinnedMessageDTO } from '@af/shared';

vi.mock('../src/state/connection.ts', () => ({ connect: () => () => {}, loadSession: () => Promise.resolve() }));

import { store } from '../src/state/store.ts';
import { applySnapshot, initialState, reduce, type ChatItem } from '../src/state/reduce.ts';
import { ChatView } from '../src/components/ChatView.tsx';
import { RightColumn } from '../src/components/RightColumn.tsx';
import { session, uiState } from './helpers/world.ts';

const pin = (seq: number, over: Partial<PinnedMessageDTO> = {}): PinnedMessageDTO =>
  ({ sessionId: 's1', seq, role: 'assistant', text: `pin ${seq}`, pinnedAt: '2026-10-01T09:00:00Z', ...over });

const items: ChatItem[] = [
  { kind: 'user', seq: 1, text: 'Liệt kê task', imageCount: 0 },
  { kind: 'assistant', seq: 2, agentRef: 'main', text: 'Danh sách task' },
  { kind: 'user', seq: 3, text: 'Làm task 1', imageCount: 0 },
  { kind: 'assistant', seq: 4, agentRef: 'main', text: 'Xong task 1' },
];

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => [] }));
  vi.stubGlobal('fetch', fetchMock);
  localStorage.clear();
});
afterEach(() => { cleanup(); store.set(() => initialState); vi.unstubAllGlobals(); });

const mount = (pins: PinnedMessageDTO[] = [], compact = false) => {
  store.set(() => ({ ...uiState({ sessions: [session('s1')] }), items: { s1: items }, pins: (pins.length ? { s1: pins } : {}) as Record<string, PinnedMessageDTO[]> }));
  return render(<ChatView sessionId="s1" compact={compact} />);
};
/** The chat plus the right column, as App lays them out in Chat mode. */
const mountWithColumn = (pins: PinnedMessageDTO[] = []) => {
  store.set(() => ({ ...uiState({ sessions: [session('s1')] }), items: { s1: items }, pins: (pins.length ? { s1: pins } : {}) as Record<string, PinnedMessageDTO[]> }));
  return render(<><ChatView sessionId="s1" /><RightColumn accounts={{}} settings={null} lines={{}} sessionId="s1" onManage={() => {}} /></>);
};
const openPinned = () => fireEvent.click(screen.getByTestId('rc-tab-pins'));

describe('reduce · pins', () => {
  it('hydrates pins from the snapshot, applies pins.updated and drops them with the session', () => {
    let s = applySnapshot(initialState, { projects: [], sessions: [session('s1')], interactions: [], pins: [pin(2), pin(9, { sessionId: 's2' })], lastSeq: 5 });
    expect(s.pins.s1.map((p) => p.seq)).toEqual([2]);
    expect(s.pins.s2.map((p) => p.seq)).toEqual([9]);
    s = reduce(s, { t: 'pins.updated', sessionId: 's1', pins: [pin(4), pin(2)], seq: 6, at: '' } as AppEvent);
    expect(s.pins.s1.map((p) => p.seq)).toEqual([4, 2]);
    s = reduce(s, { t: 'pins.updated', sessionId: 's2', pins: [], seq: 7, at: '' } as AppEvent);
    expect(s.pins.s2).toBeUndefined();
    s = reduce(s, { t: 'session.removed', sessionId: 's1', projectId: 'P', seq: 8, at: '' } as AppEvent);
    expect(s.pins.s1).toBeUndefined();
  });
});

describe('ChatView · pin messages', () => {
  it('pins an assistant message via its hover button without toggling the turn', () => {
    mount();
    const msg = screen.getByText('Xong task 1').closest('.msg') as HTMLElement;
    fireEvent.click(within(msg).getByRole('button', { name: 'Pin' }));
    expect(fetchMock).toHaveBeenCalledWith('/api/sessions/s1/pins', expect.objectContaining({ method: 'POST', body: JSON.stringify({ seq: 4 }) }));
    expect(screen.getByText('Xong task 1')).toBeInTheDocument();
  });

  it('shows a pinned message as pinned and unpins it on click', () => {
    mount([pin(3, { role: 'user', text: 'Làm task 1' })]);
    const msg = screen.getByText('Làm task 1', { selector: '.bubble' }).closest('.msg') as HTMLElement;
    const btn = within(msg).getByRole('button', { name: 'Bỏ pin' });
    expect(btn).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(btn);
    expect(fetchMock).toHaveBeenCalledWith('/api/sessions/s1/pins/3', expect.objectContaining({ method: 'DELETE' }));
  });

  it('the Pinned tab beside Tasks shows the count and the pinned text; the header has no pin toggle', () => {
    mountWithColumn([pin(2, { text: 'Danh sách task' })]);
    expect(screen.queryByTestId('pins-toggle')).not.toBeInTheDocument();
    const tab = screen.getByTestId('rc-tab-pins');
    expect(tab).toHaveTextContent('Pinned 1');
    expect(screen.queryByTestId('pins-panel')).not.toBeInTheDocument();
    openPinned();
    expect(tab).toHaveAttribute('aria-selected', 'true');
    expect(within(screen.getByTestId('pins-panel')).getByText('Danh sách task')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('rc-tab-tasks'));
    expect(screen.queryByTestId('pins-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('task-list')).toBeInTheDocument();
  });

  it('"Đi tới" expands the collapsed turn and scrolls to the message', async () => {
    mountWithColumn([pin(2, { text: 'Danh sách task' })]);
    expect(document.querySelector('[data-seq="2"]')).toBeNull(); // first turn is collapsed
    openPinned();
    fireEvent.click(within(screen.getByTestId('pins-panel')).getByRole('button', { name: 'Đi tới' }));
    await waitFor(() => expect(document.querySelector('[data-seq="2"]')).toHaveClass('pin-flash'));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it('disables "Đi tới" when the message is no longer in the chat, and unpins from the panel', () => {
    mountWithColumn([pin(99, { text: 'Tin cũ đã prune' })]);
    openPinned();
    const panel = within(screen.getByTestId('pins-panel'));
    expect(panel.getByText('Tin cũ đã prune')).toBeInTheDocument();
    expect(panel.getByRole('button', { name: 'Đi tới' })).toBeDisabled();
    fireEvent.click(panel.getByRole('button', { name: 'Bỏ pin' }));
    expect(fetchMock).toHaveBeenCalledWith('/api/sessions/s1/pins/99', expect.objectContaining({ method: 'DELETE' }));
  });

  it('the Pinned tab shows an empty hint and remembers being picked', () => {
    const { unmount } = mountWithColumn();
    expect(screen.getByTestId('rc-tab-pins')).toHaveTextContent(/^Pinned$/);
    openPinned();
    expect(screen.getByTestId('pins-panel')).toHaveTextContent('Chưa pin');
    unmount();
    mountWithColumn();
    expect(screen.getByTestId('rc-tab-pins')).toHaveAttribute('aria-selected', 'true');
  });
});
