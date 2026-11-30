// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act, fireEvent, within } from '@testing-library/react';

vi.mock('../src/state/connection.ts', () => ({ connect: () => () => {}, loadSession: () => Promise.resolve() }));

import { store } from '../src/state/store.ts';
import { initialState } from '../src/state/reduce.ts';
import { ChatView, looksUninstalledOrLoggedOut } from '../src/components/ChatView.tsx';
import { question, session, uiState } from './helpers/world.ts';
import type { ChatItem } from '../src/state/reduce.ts';
import { clearDraftsForTest } from '../src/state/draft.ts';

beforeEach(() => {
  localStorage.clear(); clearDraftsForTest();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => [] })));
});
afterEach(() => { cleanup(); store.set(() => initialState); vi.unstubAllGlobals(); });


describe('ChatView · sticky bar removed', () => {
  it('no longer renders the active-prompt-bar even when there are user prompts', () => {
    const items: ChatItem[] = [
      { kind: 'user', seq: 1, text: 'Xin chào Claude', imageCount: 0 },
      { kind: 'user', seq: 3, text: 'Câu hỏi cuối cùng', imageCount: 0 },
    ];
    store.set(() => ({
      ...uiState({ sessions: [session('s1')] }),
      items: { s1: items },
    }));

    render(<ChatView sessionId="s1" />);

    expect(screen.queryByTestId('active-prompt-bar')).not.toBeInTheDocument();
  });
});

describe('ChatView · auto-expand the latest turn', () => {
  it('expands a follow-up turn added after mount without collapsing the one already open', () => {
    const first: ChatItem[] = [
      { kind: 'user', seq: 1, text: 'Câu hỏi 1', imageCount: 0 },
      { kind: 'assistant', seq: 2, agentRef: 'main', text: 'Trả lời 1' },
    ];
    store.set(() => ({
      ...uiState({ sessions: [session('s1')] }),
      items: { s1: first },
    }));

    render(<ChatView sessionId="s1" />);

    // Mount-time lazy init already expands the only (= latest) turn.
    expect(screen.getByText('Trả lời 1')).toBeInTheDocument();
    expect(screen.queryByTestId('turn-summary')).not.toBeInTheDocument();

    // A follow-up message arrives while the chat stays open (no remount) — e.g. the user sends
    // another prompt, or the daemon's account-switch auto-continue fires. This must land in a
    // turn the effect actually re-expands, not one that stays collapsed until manually toggled.
    const second: ChatItem[] = [
      ...first,
      { kind: 'user', seq: 3, text: 'Câu hỏi 2', imageCount: 0 },
      { kind: 'assistant', seq: 4, agentRef: 'main', text: 'Trả lời 2' },
    ];
    act(() => { store.set((s) => ({ ...s, items: { ...s.items, s1: second } })); });

    // The new turn is expanded ...
    expect(screen.getByText('Trả lời 2')).toBeInTheDocument();
    // ... and the turn that was already open stays open, rather than being collapsed in favour
    // of the new one.
    expect(screen.getByText('Trả lời 1')).toBeInTheDocument();
    expect(screen.queryByTestId('turn-summary')).not.toBeInTheDocument();
  });
});

describe('ChatView · turn interrupted by a daemon restart', () => {
  const items: ChatItem[] = [
    { kind: 'user', seq: 1, text: 'Câu hỏi 1', imageCount: 0 },
    { kind: 'assistant', seq: 2, agentRef: 'main', text: 'Trả lời 1' },
    { kind: 'user', seq: 3, text: 'Câu hỏi bị mất', imageCount: 0 },
  ];

  it('explains the interruption and resends the last prompt on click', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({ ok: true, status: 200, json: async () => [] }));
    vi.stubGlobal('fetch', fetchMock);
    store.set(() => ({
      ...uiState({ sessions: [session('s1', { state: 'suspended', lastError: 'Lượt trả lời bị ngắt vì daemon khởi động lại' })] }),
      items: { s1: items },
    }));

    render(<ChatView sessionId="s1" />);

    const box = screen.getByTestId('interrupted-box');
    expect(box).toHaveTextContent('Lượt trả lời bị ngắt vì daemon khởi động lại');
    await act(async () => { screen.getByRole('button', { name: 'Resend' }).click(); });
    const sent = fetchMock.mock.calls.find(([url]) => url.includes('/api/sessions/s1/messages'));
    expect(sent).toBeDefined();
    expect(JSON.parse(String(sent![1]?.body))).toEqual({ text: 'Câu hỏi bị mất' });
  });

  it('shows nothing for a plain suspended session', () => {
    store.set(() => ({ ...uiState({ sessions: [session('s1', { state: 'suspended', lastError: null })] }), items: { s1: items } }));
    render(<ChatView sessionId="s1" />);
    expect(screen.queryByTestId('interrupted-box')).not.toBeInTheDocument();
  });
});

describe('ChatView · reuse an old prompt in the composer', () => {
  const items: ChatItem[] = [
    { kind: 'user', seq: 1, text: 'Prompt cũ\nhai dòng', imageCount: 0 },
    { kind: 'assistant', seq: 2, agentRef: 'main', text: 'Trả lời 1' },
  ];
  const input = () => screen.getByTestId('composer-input') as HTMLTextAreaElement;

  it('puts a transcript prompt into the composer without toggling its turn', () => {
    store.set(() => ({ ...uiState({ sessions: [session('s1')] }), items: { s1: items } }));
    render(<ChatView sessionId="s1" />);
    act(() => { screen.getByRole('button', { name: 'Put in input' }).click(); });
    expect(input().value).toBe('Prompt cũ\nhai dòng');
    expect(screen.getByText('Trả lời 1')).toBeInTheDocument(); // turn stayed expanded
  });

  it('keeps an existing draft and adds the prompt below it', () => {
    store.set(() => ({ ...uiState({ sessions: [session('s1')] }), items: { s1: items } }));
    render(<ChatView sessionId="s1" />);
    fireEvent.change(input(), { target: { value: 'nháp' } });
    act(() => { screen.getByRole('button', { name: 'Put in input' }).click(); });
    expect(input().value).toBe('nháp\n\nPrompt cũ\nhai dòng');
  });

  it('offers it on the interrupted notice too', () => {
    const lost: ChatItem[] = [{ kind: 'user', seq: 1, text: 'Câu hỏi bị mất', imageCount: 0 }];
    store.set(() => ({ ...uiState({ sessions: [session('s1', { state: 'suspended', lastError: 'bị ngắt' })] }), items: { s1: lost } }));
    render(<ChatView sessionId="s1" />);
    const box = screen.getByTestId('interrupted-box');
    act(() => { within(box).getByRole('button', { name: 'Put in input' }).click(); });
    expect(input().value).toBe('Câu hỏi bị mất');
  });

  it('selecting text in a prompt does not toggle the turn', () => {
    store.set(() => ({ ...uiState({ sessions: [session('s1')] }), items: { s1: items } }));
    render(<ChatView sessionId="s1" />);
    const bubble = screen.getByText(/Prompt cũ/);
    const range = document.createRange(); range.selectNodeContents(bubble);
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
    act(() => { bubble.click(); });
    window.getSelection()!.removeAllRanges();
    expect(screen.getByText('Trả lời 1')).toBeInTheDocument();
  });
});

describe('ChatView · pending questions inline', () => {
  it('shows this session\'s pending questions expanded in the chat, without the other sessions\' or an open-session link', () => {
    store.set(() => ({
      ...uiState({
        sessions: [session('s1', { state: 'waiting' }), session('s2')],
        interactions: [question('q1', 's1', 'Tea or coffee?'), question('q2', 's2', 'Other session?'), question('q3', 's1', 'Done already?', { status: 'answered' })],
      }),
      items: { s1: [] },
    }));

    render(<ChatView sessionId="s1" />);

    const box = screen.getByTestId('chat-pending');
    expect(within(box).getAllByTestId('inbox-card')).toHaveLength(1);
    expect(within(box).getByText('Tea or coffee?')).toBeInTheDocument();
    expect(within(box).getAllByTestId('option')).toHaveLength(2);
    expect(within(box).queryByTestId('open-session')).not.toBeInTheDocument();
    expect(screen.queryByText('Other session?')).not.toBeInTheDocument();
    expect(screen.queryByText('Done already?')).not.toBeInTheDocument();
  });

  it('renders no pending box when the session has no questions', () => {
    store.set(() => ({ ...uiState({ sessions: [session('s1')] }), items: { s1: [] } }));
    render(<ChatView sessionId="s1" />);
    expect(screen.queryByTestId('chat-pending')).not.toBeInTheDocument();
  });
});

describe('ChatView · no Workflow entry', () => {
  it('has no open-workflow button even when a stale caller passes onOpenWorkflow', () => {
    store.set(() => ({ ...uiState({ sessions: [session('s1')] }), items: { s1: [] } }));
    render(<ChatView sessionId="s1" {...({ onOpenWorkflow: () => {} } as object)} />);
    expect(screen.queryByTestId('open-workflow')).not.toBeInTheDocument();
  });
});

describe('ChatView · compact (bottom of the Workflow screen)', () => {
  it('hides the header but keeps the transcript and composer', () => {
    store.set(() => ({ ...uiState({ sessions: [session('s1')] }), items: { s1: [{ kind: 'user', seq: 1, text: 'Xin chào', imageCount: 0 }] } }));
    render(<ChatView sessionId="s1" compact />);
    expect(screen.queryByTestId('chat-title')).not.toBeInTheDocument();
    expect(screen.queryByTestId('open-workflow')).not.toBeInTheDocument();
    expect(screen.getByTestId('composer-input')).toBeInTheDocument();
    expect(screen.getByText('Xin chào')).toBeInTheDocument();
    expect(screen.getByTestId('composer-input')).not.toHaveFocus();
  });
});

describe('ChatView · /clear divider', () => {
  it('keeps the old messages visible above the divider', () => {
    const items: ChatItem[] = [
      { kind: 'user', seq: 1, text: 'Câu hỏi cũ', imageCount: 0 },
      { kind: 'assistant', seq: 2, agentRef: 'main', text: 'Trả lời cũ' },
      { kind: 'divider', seq: 3, text: '— context cleared —' },
    ];
    store.set(() => ({ ...uiState({ sessions: [session('s1')] }), items: { s1: items } }));
    render(<ChatView sessionId="s1" />);
    const divider = screen.getByTestId('chat-divider');
    expect(divider).toHaveTextContent('— context cleared —');
    const old = screen.getByText('Câu hỏi cũ');
    expect(old.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('Trả lời cũ')).toBeInTheDocument();
  });
});

describe('ChatView · context meter', () => {
  it('shows ctx in the HUD above the composer, not in the header', () => {
    store.set(() => ({ ...uiState({ sessions: [{ ...session('s1'), ctxUsed: 62_000, ctxWindow: 200_000 }] }), items: { s1: [] } }));
    render(<ChatView sessionId="s1" />);
    expect(within(screen.getByTestId('hud-bar')).getByTestId('hud-ctx')).toHaveTextContent('Context 31%');
    expect(document.querySelector('.chat-head [data-testid="ctx-meter"]')).toBeNull();
  });
});

describe('ChatView · not installed / not logged in hint', () => {
  it('fires for the CLI failures, not for the daemon\'s own account errors', () => {
    expect(looksUninstalledOrLoggedOut('spawn claude ENOENT')).toBe(true);
    expect(looksUninstalledOrLoggedOut('Not logged in · Please run /login')).toBe(true);
    expect(looksUninstalledOrLoggedOut('Account is not logged in')).toBe(false);
    expect(looksUninstalledOrLoggedOut('Account login has expired')).toBe(false);
    expect(looksUninstalledOrLoggedOut('Login not completed')).toBe(false);
    expect(looksUninstalledOrLoggedOut(null)).toBe(false);
  });
});
