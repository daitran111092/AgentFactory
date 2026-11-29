// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { PaneActions } from '../src/components/PaneActions.tsx';
import { NewSession } from '../src/components/NewSession.tsx';
import { ChatView } from '../src/components/ChatView.tsx';
import { store } from '../src/state/store.ts';
import { initialState } from '../src/state/reduce.ts';

vi.mock('../src/api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.ts')>();
  return { ...actual, Api: { ...actual.Api, suggestions: vi.fn().mockResolvedValue([]) } };
});
vi.mock('../src/state/connection.ts', () => ({ connect: () => () => {}, loadSession: () => Promise.resolve() }));
afterEach(cleanup);
Element.prototype.scrollIntoView = () => {};
const noop = { onSplit: () => {}, onAdd: () => {}, onClose: () => {} };

describe('PaneActions', () => {
  it('count 1: split buttons, no close', () => {
    const onSplit = vi.fn();
    render(<PaneActions count={1} {...noop} onSplit={onSplit} />);
    fireEvent.click(screen.getByRole('button', { name: 'Split right' }));
    fireEvent.click(screen.getByRole('button', { name: 'Split down' }));
    expect(onSplit.mock.calls).toEqual([['row'], ['col']]);
    expect(screen.queryByRole('button', { name: 'Close pane' })).toBeNull();
  });
  it('count 2: add + close', () => {
    render(<PaneActions count={2} {...noop} />);
    expect(screen.getByRole('button', { name: '＋ pane' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Close pane' })).toBeInTheDocument();
  });
  it('count 4: add disabled with title', () => {
    render(<PaneActions count={4} {...noop} />);
    const b = screen.getByRole('button', { name: '＋ pane' });
    expect(b).toBeDisabled();
    expect(b).toHaveAttribute('title', 'Max 4 panes');
  });
});

describe('pane-ready views', () => {
  it('two ChatViews: only the autoFocus one focuses, no #composer-input', () => {
    const s = (id: string) => ({ id, projectId: 'p', title: id, state: 'idle', vendor: 'claude', permissionMode: 'default' }) as never;
    store.set(() => ({ ...initialState, sessions: { a: s('a'), b: s('b') }, items: { a: [], b: [] } }));
    const { container } = render(<><ChatView sessionId="a" /><ChatView sessionId="b" autoFocus={false} actions={<i data-testid="act" />} /></>);
    const inputs = screen.getAllByTestId('composer-input');
    expect(document.activeElement).toBe(inputs[0]);
    expect(container.querySelectorAll('[id="composer-input"]').length).toBe(0);
    expect(screen.getByTestId('act').parentElement).toHaveClass('chat-actions');
  });
  it('two NewSessions: no duplicate ids', () => {
    store.set(() => ({ ...initialState }));
    const { container } = render(<><NewSession onCreated={() => {}} /><NewSession onCreated={() => {}} autoFocus={false} /></>);
    const ids = [...container.querySelectorAll('[id]')].map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(screen.getAllByTestId('project-root')).toHaveLength(2);
  });
  it('NewSession draftKey keeps text across remount', () => {
    store.set(() => ({ ...initialState }));
    const a = render(<NewSession onCreated={() => {}} draftKey="p1" />);
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'hello' } });
    fireEvent.change(screen.getByTestId('project-root'), { target: { value: '/x/y' } });
    a.unmount();
    render(<NewSession onCreated={() => {}} draftKey="p1" />);
    expect(screen.getByTestId('composer-input')).toHaveValue('hello');
    expect(screen.getByTestId('project-root')).toHaveValue('/x/y');
  });
});
