// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import { sessionFromHash } from '../src/deeplink.ts';

let onMessage: (m: any) => void = () => {};
vi.mock('../src/api.ts', () => ({
  connectRelay: (_token: string, onMsg: (m: any) => void) => { onMessage = onMsg; return { send: vi.fn(), close: vi.fn() }; },
}));
vi.mock('../src/cache.ts', () => ({
  loadList: () => Promise.resolve(null), saveList: () => Promise.resolve(), saveSession: () => Promise.resolve(), loadSession: () => Promise.resolve(null),
}));
const { App } = await import('../src/App.tsx');

const snapshot = (ids: string[]) => ({ t: 'snapshot', sessions: ids.map((id) => ({ id, title: `Title ${id}`, state: 'idle', cwd: '/x', projectId: 'p' })),
  interactions: [], lastSeq: 0, bridgeOnline: true, projects: [{ id: 'p', name: 'P' }], groups: [] });

afterEach(() => { cleanup(); history.replaceState(null, '', '/'); });

describe('sessionFromHash', () => {
  it('reads #session=<id>, else null', () => {
    expect(sessionFromHash('#session=a%2Fb%20c')).toBe('a/b c');
    expect(sessionFromHash('#other=1')).toBeNull();
    expect(sessionFromHash('')).toBeNull();
  });
});

describe('App #session deep link', () => {
  it('opens the linked session once it arrives, then clears the hash', async () => {
    history.replaceState(null, '', '/#session=s2');
    render(<App />);
    await act(async () => { onMessage(snapshot(['s1', 's2'])); });
    expect(screen.getByText('Title s2')).toBeInTheDocument();
    expect(screen.queryByText('Title s1')).not.toBeInTheDocument();
    expect(location.hash).toBe('');
  });
  it('switches session when the hash changes on an open page', async () => {
    render(<App />);
    await act(async () => { onMessage(snapshot(['s1', 's2'])); });
    expect(screen.getByText('Title s1')).toBeInTheDocument(); // the list
    await act(async () => { history.replaceState(null, '', '/#session=s1'); window.dispatchEvent(new HashChangeEvent('hashchange')); });
    expect(screen.queryByText('Title s2')).not.toBeInTheDocument();
    expect(location.hash).toBe('');
  });
});
