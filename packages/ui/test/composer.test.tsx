// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { Composer } from '../src/components/Composer.tsx';
import { Api } from '../src/api.ts';
import { store } from '../src/state/store.ts';
import { initialState, clearChat } from '../src/state/reduce.ts';

vi.mock('../src/api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.ts')>();
  return { ...actual, Api: { ...actual.Api, send: vi.fn() } };
});

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  store.set(() => initialState);
});
afterEach(() => { cleanup(); store.set(() => initialState); });

// -----------------------------------------------------------------------
// Reducer unit tests
// -----------------------------------------------------------------------
describe('reducer · clearChat', () => {
  it('sets clearedBySession[sessionId] = atSeq and persists to localStorage', () => {
    const s0 = { ...initialState, lastSeq: 42 };
    const s1 = clearChat(s0, 'sess-1', 42);
    expect(s1.clearedBySession['sess-1']).toBe(42);
    // other sessions unaffected
    expect(s1.clearedBySession['sess-2']).toBeUndefined();
    // persisted to localStorage
    const stored = JSON.parse(localStorage.getItem('af.clearedBySession')!);
    expect(stored['sess-1']).toBe(42);
  });

  it('accumulates multiple sessions', () => {
    const s0 = clearChat(initialState, 'a', 10);
    const s1 = clearChat(s0, 'b', 20);
    expect(s1.clearedBySession).toEqual({ a: 10, b: 20 });
  });
});

// -----------------------------------------------------------------------
// Composer integration tests
// -----------------------------------------------------------------------
describe('Composer · /clear command', () => {
  it('dispatches clearChat to store and does NOT call api.send', async () => {
    store.set((s) => ({ ...s, lastSeq: 7 }));
    const onSubmit = vi.fn();
    render(<Composer sessionId="sess-1" onSubmit={onSubmit} />);
    const input = screen.getByTestId('composer-input');
    fireEvent.change(input, { target: { value: '/clear' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(store.get().clearedBySession['sess-1']).toBe(7));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(Api.send).not.toHaveBeenCalled();
    // input is cleared
    expect(input).toHaveValue('');
  });
});

describe('Composer · /compact command', () => {
  it('sends /compact as a normal message via onSubmit', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<Composer sessionId="sess-1" onSubmit={onSubmit} />);
    const input = screen.getByTestId('composer-input');
    fireEvent.change(input, { target: { value: '/compact' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ text: '/compact' })
    ));
    expect(input).toHaveValue('');
  });
});

describe('Composer · slash-hint dropdown', () => {
  it('appears when typing "/" and dismisses on Escape', async () => {
    render(<Composer onSubmit={vi.fn()} />);
    const input = screen.getByTestId('composer-input');

    // No hint initially
    expect(screen.queryByTestId('slash-hint')).toBeNull();

    // Hint appears on "/"
    fireEvent.change(input, { target: { value: '/' } });
    await waitFor(() => expect(screen.getByTestId('slash-hint')).toBeInTheDocument());

    // Both commands are visible
    expect(screen.getByTestId('slash-hint-item-clear')).toBeInTheDocument();
    expect(screen.getByTestId('slash-hint-item-compact')).toBeInTheDocument();

    // Escape dismisses
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('slash-hint')).toBeNull());
  });

  it('filters commands as user types more characters', async () => {
    render(<Composer onSubmit={vi.fn()} />);
    const input = screen.getByTestId('composer-input');

    fireEvent.change(input, { target: { value: '/cl' } });
    await waitFor(() => expect(screen.getByTestId('slash-hint')).toBeInTheDocument());
    expect(screen.getByTestId('slash-hint-item-clear')).toBeInTheDocument();
    expect(screen.queryByTestId('slash-hint-item-compact')).toBeNull();
  });

  it('clicking a hint item fills the input', async () => {
    render(<Composer onSubmit={vi.fn()} />);
    const input = screen.getByTestId('composer-input');

    fireEvent.change(input, { target: { value: '/' } });
    await waitFor(() => expect(screen.getByTestId('slash-hint-item-compact')).toBeInTheDocument());

    fireEvent.mouseDown(screen.getByTestId('slash-hint-item-compact'));
    expect(input).toHaveValue('/compact');
    expect(screen.queryByTestId('slash-hint')).toBeNull();
  });

  it('disappears when input is changed to non-slash text', async () => {
    render(<Composer onSubmit={vi.fn()} />);
    const input = screen.getByTestId('composer-input');

    fireEvent.change(input, { target: { value: '/' } });
    await waitFor(() => expect(screen.getByTestId('slash-hint')).toBeInTheDocument());

    fireEvent.change(input, { target: { value: 'hello' } });
    await waitFor(() => expect(screen.queryByTestId('slash-hint')).toBeNull());
  });
});
