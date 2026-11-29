// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

vi.mock('../src/state/connection.ts', () => ({ connect: () => () => {}, loadSession: () => Promise.resolve() }));

import { store } from '../src/state/store.ts';
import { initialState } from '../src/state/reduce.ts';
import { WorkflowScreen } from '../src/components/WorkflowScreen.tsx';
import { installCanvasStubs } from './helpers/canvas.ts';
import { session, uiState } from './helpers/world.ts';

beforeEach(() => {
  installCanvasStubs();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => [] })));
});
afterEach(() => { cleanup(); store.set(() => initialState); vi.unstubAllGlobals(); });

describe('WorkflowScreen', () => {
  it('chat compact floats inside the stage, over its left third (spec #6)', () => {
    store.set(() => ({ ...uiState({ sessions: [session('s1')] }),
      lines: { s1: { sessionId: 's1', mode: 'chat', units: [], workers: [], asks: [], recent: [], warning: null, updatedAt: '' } } }));
    render(<WorkflowScreen sessionId="s1" onBack={() => {}} onOpenChat={() => {}} />);
    const stage = document.querySelector('.map-stage') as HTMLElement;
    const chat = screen.getByTestId('wf-chat');
    expect(stage.contains(chat)).toBe(true);
    expect(stage.style.getPropertyValue('--wf-chat-w')).toBe('33.3333%');
    expect(chat.querySelector('section.chat.compact')).not.toBeNull();
    expect(screen.queryByTestId('chat-title')).not.toBeInTheDocument();
  });
});
