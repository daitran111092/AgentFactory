// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

vi.mock('../src/state/connection.ts', () => ({ connect: () => () => {}, loadSession: () => Promise.resolve() }));

import { store } from '../src/state/store.ts';
import { initialState } from '../src/state/reduce.ts';
import { Api } from '../src/api.ts';
import { ChatView } from '../src/components/ChatView.tsx';
import { session, uiState } from './helpers/world.ts';

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => [] })));
});
afterEach(() => { cleanup(); store.set(() => initialState); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('chat header Close', () => {
  it('an idle session has an icon-only Close that POSTs /close', () => {
    const close = vi.spyOn(Api, 'close').mockResolvedValue(undefined as never);
    store.set(() => uiState({ sessions: [session('s1', { state: 'idle' })] }));
    render(<ChatView sessionId="s1" />);
    const btn = screen.getByTestId('close-button');
    expect(btn).toHaveAccessibleName('Close session');
    expect(btn).toHaveTextContent('');
    expect(btn.querySelector('svg')).not.toBeNull();
    fireEvent.click(btn);
    expect(close).toHaveBeenCalledWith('s1');
  });

  it('a closed (suspended) session shows neither the Close button nor a Suspended pill', () => {
    store.set(() => uiState({ sessions: [session('s1', { state: 'suspended' })] }));
    render(<ChatView sessionId="s1" />);
    expect(screen.queryByTestId('close-button')).toBeNull();
    expect(screen.queryByTestId('chat-state')).toBeNull();
    expect(screen.queryByText('Suspended')).toBeNull();
  });

  it('header: no state pill; icon-only Stop · In Review · Mark Done (primary) · Close in that order', () => {
    store.set(() => uiState({ sessions: [session('s1', { state: 'waiting' })] }));
    render(<ChatView sessionId="s1" />);
    expect(screen.queryByTestId('chat-state')).toBeNull();
    expect(screen.queryByText('Waiting')).toBeNull();
    const ids = [...document.querySelectorAll('.chat-actions button')].map((b) => b.getAttribute('data-testid'));
    expect(ids).toEqual(['stop-button', 'in-review', 'mark-done', 'close-button']);
    expect(screen.getByTestId('mark-done')).toHaveClass('primary');
    for (const id of ids) expect(screen.getByTestId(id!)).toHaveTextContent('');
    expect(screen.getByTestId('chat-head')).toHaveAttribute('data-state', 'waiting');
  });

  it('no account chip in the header (it lives in the accounts dock); mode + effort sit left of Send', () => {
    store.set(() => uiState({ sessions: [session('s1', { state: 'idle', accountId: 'a1' })] }));
    render(<ChatView sessionId="s1" />);
    expect(screen.queryByTestId('account-chip')).toBeNull();
    const controls = screen.getByTestId('session-controls');
    expect(controls.closest('.composer-row')).not.toBeNull();
    expect(controls.nextElementSibling).toBe(screen.getByTestId('composer-send'));
  });
});
