// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

vi.mock('../src/state/connection.ts', () => ({ connect: () => () => {}, loadSession: () => Promise.resolve() }));

import { store } from '../src/state/store.ts';
import { initialState } from '../src/state/reduce.ts';
import { Api } from '../src/api.ts';
import { ChatView } from '../src/components/ChatView.tsx';
import { SessionRow } from '../src/components/SessionRow.tsx';
import { buildSidebarTree } from '../src/sidebar/tree.ts';
import { session, uiState } from './helpers/world.ts';

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => [] })));
});
afterEach(() => { cleanup(); store.set(() => initialState); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const dot = () => document.querySelector('.side-item .dot')!;
const row = (over: Parameters<typeof session>[1]) =>
  <SessionRow session={session('s1', over)} selected={false} asking={false} onOpen={() => {}} />;

describe('In Review (green 🔍 instead of the dot)', () => {
  it('a parked In Review session shows the magnifier; running / waiting / error keep their dot', () => {
    const { rerender } = render(row({ state: 'idle', needsReview: true, inReview: true }));
    expect(dot()).toHaveClass('in-review');
    expect(dot()).toHaveAttribute('aria-label', 'In Review · awaiting verify');
    expect(dot().querySelector('svg[data-icon="search"]')).not.toBeNull();
    rerender(row({ state: 'suspended', needsReview: false, inReview: true }));
    expect(dot()).toHaveClass('in-review');
    for (const state of ['running', 'waiting', 'error'] as const) {
      rerender(row({ state, inReview: true }));
      expect(dot()).toHaveClass(state);
      expect(dot()).not.toHaveClass('in-review');
    }
    rerender(row({ state: 'idle', needsReview: true, inReview: false }));
    expect(dot()).toHaveClass('review');
  });

  it('header toggle PATCHes inReview on/off; hidden once done', () => {
    const patch = vi.spyOn(Api, 'patchSession').mockResolvedValue({} as never);
    store.set(() => uiState({ sessions: [session('s1', { state: 'idle', inReview: false })] }));
    render(<ChatView sessionId="s1" />);
    expect(screen.getByTestId('in-review')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('in-review')).toHaveClass('btn', 'outline');
    expect(screen.getByTestId('in-review')).not.toHaveClass('primary');
    fireEvent.click(screen.getByTestId('in-review'));
    expect(patch).toHaveBeenLastCalledWith('s1', { inReview: true });
    cleanup();
    store.set(() => uiState({ sessions: [session('s1', { state: 'running', inReview: true })] }));
    render(<ChatView sessionId="s1" />);
    expect(screen.getByTestId('in-review')).toHaveClass('on');
    fireEvent.click(screen.getByTestId('in-review'));
    expect(patch).toHaveBeenLastCalledWith('s1', { inReview: false });
    cleanup();
    store.set(() => uiState({ sessions: [session('s1', { state: 'done' })] }));
    render(<ChatView sessionId="s1" />);
    expect(screen.queryByTestId('in-review')).toBeNull();
  });

  it('In Review sessions sort with the finished-not-done tier, above plain idle ones', () => {
    const P = { id: 'P', root: '/P', name: 'P', aidlc: false, visible: true, createdAt: 'x', hubName: null, hubIconVersion: null, hubIdHint: null, hubPrompted: false, operatingModel: null, inactiveAt: null, accountId: null };
    const a = session('a', { projectId: 'P', state: 'idle', updatedAt: '2026-09-30T12:00:00Z' });
    const b = session('b', { projectId: 'P', state: 'idle', inReview: true, updatedAt: '2026-09-30T10:00:00Z' });
    const tree = buildSidebarTree({ projects: { P }, sessions: { a, b }, interactions: {} } as never);
    expect(tree[0]!.sessions.direct.map((s) => s.id)).toEqual(['b', 'a']);
  });
});
