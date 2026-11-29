// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within, fireEvent } from '@testing-library/react';

vi.mock('../src/state/connection.ts', () => ({ connect: () => () => {}, loadSession: () => Promise.resolve() }));

import { store } from '../src/state/store.ts';
import { initialState } from '../src/state/reduce.ts';
import { ChatView } from '../src/components/ChatView.tsx';
import { session, uiState } from './helpers/world.ts';
import { clearDraftsForTest } from '../src/state/draft.ts';

beforeEach(() => {
  localStorage.clear(); clearDraftsForTest();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => [] })));
});
afterEach(() => { cleanup(); store.set(() => initialState); vi.unstubAllGlobals(); });

const open = (vendor: 'claude' | 'codex') => {
  store.set(() => ({ ...uiState({ sessions: [session('s1', { vendor })] }), items: { s1: [] } }));
  render(<ChatView sessionId="s1" />);
};

describe('ChatView · vendor', () => {
  it('a Codex session shows the Codex mark by the title, no mode/effort controls, the Codex placeholder', () => {
    open('codex');
    expect(within(screen.getByTestId('chat-head')).getByTestId('vendor-codex')).toBeInTheDocument();
    expect(screen.queryByTestId('session-controls')).toBeNull();
    expect((screen.getByTestId('composer-input') as HTMLTextAreaElement).placeholder).toBe('Type a request for Codex… (Enter to send, Shift+Enter for a new line)');
    expect(screen.queryByText(/Shift\+Tab: change mode/)).toBeNull();
  });

  it('a Codex session offers no /clear or /compact hints; a Claude one does', () => {
    open('codex');
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: '/c' } });
    expect(screen.queryByTestId('slash-hint')).toBeNull();
    cleanup();
    open('claude');
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: '/cl' } });
    expect(screen.getByTestId('slash-hint-item-clear')).toBeInTheDocument();
  });

  it('a Claude session keeps its controls, placeholder and no mark', () => {
    open('claude');
    expect(screen.getByTestId('session-controls')).toBeInTheDocument();
    expect(screen.queryByTestId('vendor-claude')).toBeNull();
    expect((screen.getByTestId('composer-input') as HTMLTextAreaElement).placeholder).toMatch(/^Type a request for Claude/);
  });
});

describe('ChatView · group', () => {
  it('shows the group name next to the project name for a grouped session', () => {
    const base = uiState({ sessions: [session('s1', { groupId: 'g1' })] });
    const pid = base.sessions.s1!.projectId;
    store.set(() => ({ ...base, items: { s1: [] }, groups: { [pid]: [{ id: 'g1', projectId: pid, name: 'Sprint 12', createdAt: '' }] } }));
    render(<ChatView sessionId="s1" />);
    expect(screen.getByTestId('chat-project')).toHaveTextContent(/ \/ Sprint 12$/);
  });

  it('shows only the project name for an ungrouped session', () => {
    open('claude');
    expect(screen.getByTestId('chat-project').textContent).not.toContain('/');
  });
});
