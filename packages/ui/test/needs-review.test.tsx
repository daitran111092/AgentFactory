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
import { session, uiState } from './helpers/world.ts';

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => [] })));
});
afterEach(() => { cleanup(); store.set(() => initialState); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const dot = () => document.querySelector('.side-item .dot')!;

describe('needs review (purple dot + Mark Done)', () => {
  it('purple dot for a finished session waiting to be looked at; running / error keep their colour', () => {
    const { rerender } = render(<SessionRow session={session('s1', { state: 'idle', needsReview: true })} selected={false} asking={false} onOpen={() => {}} />);
    expect(dot()).toHaveClass('review');
    expect(dot()).toHaveAttribute('aria-label', 'Xong · cần xem');
    rerender(<SessionRow session={session('s1', { state: 'suspended', needsReview: true })} selected={false} asking={false} onOpen={() => {}} />);
    expect(dot()).toHaveClass('review');
    rerender(<SessionRow session={session('s1', { state: 'running', needsReview: false })} selected={false} asking={false} onOpen={() => {}} />);
    expect(dot()).toHaveClass('running');
    rerender(<SessionRow session={session('s1', { state: 'error', needsReview: true })} selected={false} asking={false} onOpen={() => {}} />);
    expect(dot()).toHaveClass('error');
    expect(dot()).not.toHaveClass('review');
    rerender(<SessionRow session={session('s1', { state: 'idle', needsReview: false })} selected={false} asking={false} onOpen={() => {}} />);
    expect(dot()).toHaveClass('idle');
  });

  it('Mark Done in the chat header only when needed; it PATCHes needsReview false', () => {
    const patch = vi.spyOn(Api, 'patchSession').mockResolvedValue({} as never);
    store.set(() => uiState({ sessions: [session('s1', { state: 'idle', needsReview: true })] }));
    render(<ChatView sessionId="s1" />);
    fireEvent.click(screen.getByTestId('mark-done'));
    expect(patch).toHaveBeenCalledWith('s1', { needsReview: false });
    cleanup();
    store.set(() => uiState({ sessions: [session('s1', { state: 'idle', needsReview: false })] }));
    render(<ChatView sessionId="s1" />);
    expect(screen.queryByTestId('mark-done')).not.toBeInTheDocument();
  });

});
