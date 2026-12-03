// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { Composer } from '../src/components/Composer.tsx';
import { Api, ApiError } from '../src/api.ts';
import { store } from '../src/state/store.ts';
import { initialState, reduce, withItems } from '../src/state/reduce.ts';

vi.mock('../src/api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.ts')>();
  return { ...actual, Api: { ...actual.Api, send: vi.fn(), clearSession: vi.fn() } };
});

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  store.set(() => initialState);
});
afterEach(() => { cleanup(); store.set(() => initialState); });

// -----------------------------------------------------------------------
// Reducer: session.cleared → divider (old messages stay)
// -----------------------------------------------------------------------
describe('reducer · session.cleared', () => {
  const ev = (seq: number, b: object) => ({ seq, at: 'x', ...b }) as any;
  it('appends a divider after the old messages and drops the empty /clear turn footer', () => {
    let s = withItems(initialState, 's1', [
      ev(1, { t: 'message.user', sessionId: 's1', text: 'hi', imageCount: 0 }),
      ev(2, { t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'hello' }),
    ]);
    s = { ...s, lastSeq: 2 };
    s = reduce(s, ev(3, { t: 'session.cleared', sessionId: 's1' }));
    s = reduce(s, ev(4, { t: 'turn.finished', sessionId: 's1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, durationMs: 5, isError: false }));
    expect(s.items.s1.map((i) => i.kind)).toEqual(['user', 'assistant', 'divider']);
    expect(s.items.s1[2]).toEqual({ kind: 'divider', seq: 3, text: '— context cleared —' });
  });

  it('keeps an error result after a divider (only the empty /clear result is dropped)', () => {
    let s = { ...withItems(initialState, 's1', []), lastSeq: 0 };
    s = reduce(s, ev(1, { t: 'session.cleared', sessionId: 's1' }));
    s = reduce(s, ev(2, { t: 'turn.finished', sessionId: 's1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, durationMs: 5, isError: true }));
    expect(s.items.s1.map((i) => i.kind)).toEqual(['divider', 'turn']);
  });
});

// -----------------------------------------------------------------------
// Composer integration tests
// -----------------------------------------------------------------------
describe('Composer · /clear command', () => {
  it('calls Api.clearSession and does NOT call onSubmit / api.send', async () => {
    vi.mocked(Api.clearSession).mockResolvedValue({} as any);
    const onSubmit = vi.fn();
    render(<Composer sessionId="sess-1" onSubmit={onSubmit} />);
    const input = screen.getByTestId('composer-input');
    fireEvent.change(input, { target: { value: '/clear' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(Api.clearSession).toHaveBeenCalledWith('sess-1'));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(Api.send).not.toHaveBeenCalled();
    await waitFor(() => expect(input).toHaveValue(''));
  });

  it('shows the busy message on 409 and keeps the text', async () => {
    vi.mocked(Api.clearSession).mockRejectedValue(new ApiError(409, 'Running — wait until it finishes, then /clear'));
    render(<Composer sessionId="sess-1" onSubmit={vi.fn()} />);
    const input = screen.getByTestId('composer-input');
    fireEvent.change(input, { target: { value: '/clear' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByText('Running — wait until it finishes, then /clear')).toBeInTheDocument());
    expect(input).toHaveValue('/clear');
  });

  it('describes /clear as clearing the Claude context', async () => {
    render(<Composer sessionId="sess-1" onSubmit={vi.fn()} />);
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: '/cl' } });
    await waitFor(() => expect(screen.getByTestId('slash-hint-item-clear')).toHaveTextContent('Clear Claude context (keeps old messages)'));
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

describe('Composer · hint line', () => {
  it('shows the how-to while empty (full text on hover) and steps aside once there is text', () => {
    render(<Composer sessionId="sess-hint" onSubmit={vi.fn()} />);
    expect(screen.getByTestId('composer-hint')).toHaveTextContent(/Paste or drop images/);
    expect(screen.getByTestId('composer-hint').parentElement).toHaveAttribute('title', expect.stringMatching(/@ files/));
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'hello' } });
    expect(screen.queryByTestId('composer-hint')).toBeNull();
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: '' } });
    expect(screen.getByTestId('composer-hint')).toBeInTheDocument();
  });
});
