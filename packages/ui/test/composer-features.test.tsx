// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { Composer, clearComposerCachesForTest } from '../src/components/Composer.tsx';
import { Api } from '../src/api.ts';
import { store } from '../src/state/store.ts';
import { initialState, reduce, withItems, type UiState } from '../src/state/reduce.ts';
import { clearDraftsForTest, loadDraft } from '../src/state/draft.ts';

vi.mock('../src/api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.ts')>();
  return { ...actual, Api: { ...actual.Api, send: vi.fn(), clearSession: vi.fn(), fsFiles: vi.fn(), projectCommands: vi.fn() } };
});

const box = () => screen.getByTestId('composer-input') as HTMLTextAreaElement;
const type = (value: string, caret = value.length) => {
  fireEvent.change(box(), { target: { value, selectionStart: caret, selectionEnd: caret } });
};
const userItem = (seq: number, text: string) => ({ seq, at: 'x', t: 'message.user', sessionId: 's1', text, imageCount: 0 }) as any;

beforeEach(() => {
  localStorage.clear();
  clearDraftsForTest();
  clearComposerCachesForTest();
  vi.clearAllMocks();
  store.set(() => initialState);
});
afterEach(() => { cleanup(); store.set(() => initialState); delete window.afDesktop; });

describe('auto-grow (#1)', () => {
  it('sets the height from scrollHeight when the text changes', () => {
    const spy = vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockReturnValue(140);
    render(<Composer onSubmit={vi.fn()} />);
    type('line 1\nline 2\nline 3\nline 4');
    expect(box().style.height).toBe('142px');
    spy.mockRestore();
  });
});

describe('keep typing while sending (#4)', () => {
  it('the box stays enabled and text typed during the send is kept', async () => {
    let finish!: () => void;
    const onSubmit = vi.fn(() => new Promise<void>((r) => { finish = r; }));
    render(<Composer onSubmit={onSubmit} />);
    type('first');
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(box()).not.toBeDisabled();
    type('second, typed while sending');
    await act(async () => { finish(); });
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ text: 'first' }));
    expect(box()).toHaveValue('second, typed while sending');
  });

  it('keeps only what was typed after the sent text', async () => {
    let finish!: () => void;
    const onSubmit = vi.fn(() => new Promise<void>((r) => { finish = r; }));
    render(<Composer onSubmit={onSubmit} />);
    type('fix bug');
    fireEvent.keyDown(box(), { key: 'Enter' });
    type('fix bug also tests');
    await act(async () => { finish(); });
    expect(box()).toHaveValue('also tests');
  });

  it('clears the box when nothing was typed meanwhile', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<Composer onSubmit={onSubmit} />);
    type('hello');
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(box()).toHaveValue(''));
  });
});

describe('prompt history (#5)', () => {
  it('↑ in an empty box walks back through the session prompts, ↓ returns to the draft', () => {
    store.set((s) => withItems(s, 's1', [userItem(1, 'one'), userItem(2, 'two')]));
    render(<Composer sessionId="s1" onSubmit={vi.fn()} />);
    fireEvent.keyDown(box(), { key: 'ArrowUp' });
    expect(box()).toHaveValue('two');
    fireEvent.keyDown(box(), { key: 'ArrowUp' });
    expect(box()).toHaveValue('one');
    fireEvent.keyDown(box(), { key: 'ArrowUp' });
    expect(box()).toHaveValue('one');
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    expect(box()).toHaveValue('two');
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    expect(box()).toHaveValue('');
  });

  it('↑ does nothing while editing typed text', () => {
    store.set((s) => withItems(s, 's1', [userItem(1, 'one')]));
    render(<Composer sessionId="s1" onSubmit={vi.fn()} />);
    type('my own text');
    fireEvent.keyDown(box(), { key: 'ArrowUp' });
    expect(box()).toHaveValue('my own text');
  });
});

describe('slash commands from the CLI (#2)', () => {
  const cmds = [
    { name: 'review', description: 'Review the diff', argumentHint: '[pr]' },
    { name: 'graphify', description: 'Knowledge graph' },
    { name: 'clear', description: 'dup of the app command' },
  ];

  it('lists app commands first, then the session commands; fuzzy filter; Tab fills with a space', async () => {
    store.set((s) => ({ ...s, commands: { s1: cmds } }));
    render(<Composer sessionId="s1" onSubmit={vi.fn()} />);
    type('/');
    const items = screen.getAllByRole('option').map((li) => li.getAttribute('data-testid'));
    expect(items).toEqual(['slash-hint-item-clear', 'slash-hint-item-compact', 'slash-hint-item-review', 'slash-hint-item-graphify']);
    expect(screen.getByTestId('slash-hint-item-review')).toHaveTextContent('[pr]');
    type('/grf');
    expect(screen.getAllByRole('option').map((li) => li.textContent)).toEqual([expect.stringContaining('/graphify')]);
    fireEvent.keyDown(box(), { key: 'Tab' });
    expect(box()).toHaveValue('/graphify ');
    expect(screen.queryByTestId('slash-hint')).toBeNull();
  });

  it('Tab on a command already typed in full keeps the caret where typing continues', () => {
    render(<Composer sessionId="s1" onSubmit={vi.fn()} />);
    type('/clear');
    fireEvent.keyDown(box(), { key: 'Tab' });
    expect(box()).toHaveValue('/clear');
    type('/clear x');
    expect(box()).toHaveValue('/clear x');
    expect(box().selectionStart).toBe(8);
  });

  it('a failed (empty) project list is asked again next time', async () => {
    vi.mocked(Api.projectCommands).mockResolvedValue({ commands: [] });
    const { unmount } = render(<Composer projectId="p1" onSubmit={vi.fn()} />);
    type('/');
    await waitFor(() => expect(Api.projectCommands).toHaveBeenCalledTimes(1));
    unmount();
    render(<Composer projectId="p1" onSubmit={vi.fn()} />);
    type('/');
    await waitFor(() => expect(Api.projectCommands).toHaveBeenCalledTimes(2));
  });

  it('a session without its own list asks the project once', async () => {
    vi.mocked(Api.projectCommands).mockResolvedValue({ commands: [{ name: 'deploy', description: 'Ship it' }] });
    render(<Composer sessionId="s1" projectId="p1" onSubmit={vi.fn()} />);
    type('/dep');
    await waitFor(() => expect(screen.getByTestId('slash-hint-item-deploy')).toBeInTheDocument());
    type('/de');
    expect(Api.projectCommands).toHaveBeenCalledTimes(1);
  });

  it('no slash popup when slashCommands is off', () => {
    render(<Composer onSubmit={vi.fn()} slashCommands={false} />);
    type('/');
    expect(screen.queryByTestId('slash-hint')).toBeNull();
  });
});

describe('@ file mentions (#3)', () => {
  it('lists the cwd files ranked by the query and inserts @path', async () => {
    vi.mocked(Api.fsFiles).mockResolvedValue({ files: ['src/main.ts', 'src/state/store.ts', 'README.md'], truncated: false });
    render(<Composer cwd="/repo" onSubmit={vi.fn()} />);
    type('look at @stor');
    await waitFor(() => expect(screen.getByTestId('mention-hint-item-0')).toHaveTextContent('src/state/store.ts'));
    expect(Api.fsFiles).toHaveBeenCalledWith('/repo');
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(box()).toHaveValue('look at @src/state/store.ts ');
    expect(screen.queryByTestId('mention-hint')).toBeNull();
  });

  it('Escape closes the list and keeps the text', async () => {
    vi.mocked(Api.fsFiles).mockResolvedValue({ files: ['a.ts'], truncated: false });
    render(<Composer cwd="/repo" onSubmit={vi.fn()} />);
    type('@a');
    await waitFor(() => expect(screen.getByTestId('mention-hint')).toBeInTheDocument());
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(screen.queryByTestId('mention-hint')).toBeNull();
    expect(box()).toHaveValue('@a');
  });

  it('no file list without a cwd', () => {
    render(<Composer onSubmit={vi.fn()} />);
    type('@a');
    expect(screen.queryByTestId('mention-hint')).toBeNull();
  });
});

describe('long paste collapse + size counter (#12)', () => {
  const long = Array.from({ length: 40 }, (_, i) => `line ${i} of the log`).join('\n');
  const paste = (text: string) => fireEvent.paste(box(), { clipboardData: { items: [], getData: () => text } });

  it('a long paste becomes a token and is expanded on send', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<Composer onSubmit={onSubmit} />);
    type('see: ');
    paste(long);
    expect(box()).toHaveValue('see: [Pasted #1 · 40 lines]');
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ text: `see: ${long}` })));
  });

  it('short pastes are left to the browser', () => {
    render(<Composer onSubmit={vi.fn()} />);
    paste('short');
    expect(box()).toHaveValue('');
  });

  it('the paste block is part of the session draft', () => {
    render(<Composer sessionId="s1" onSubmit={vi.fn()} />);
    paste(long);
    expect(loadDraft('s1').pastes).toEqual({ 1: long });
  });

  it('shows chars and ~tokens for long input (counting expanded pastes)', () => {
    render(<Composer onSubmit={vi.fn()} />);
    expect(screen.queryByTestId('composer-size')).toBeNull();
    paste('x'.repeat(4000));
    expect(screen.getByTestId('composer-size')).toHaveTextContent('4,000 chars · ~1.0k tokens');
  });
});

describe('drag & drop (#6)', () => {
  const drop = (files: File[]) => fireEvent.drop(box().closest('.composer')!, { dataTransfer: { files, types: ['Files'] } });

  it('dropped files become @paths relative to the cwd (desktop)', () => {
    window.afDesktop = { pathForFile: (f: File) => (f.name === 'a.ts' ? '/repo/src/a.ts' : '/elsewhere/My File.md') };
    render(<Composer cwd="/repo" onSubmit={vi.fn()} />);
    type('check');
    drop([new File(['x'], 'a.ts', { type: 'text/plain' }), new File(['y'], 'b.md', { type: 'text/markdown' })]);
    expect(box()).toHaveValue('check @src/a.ts @"/elsewhere/My File.md" ');
  });

  it('without the desktop bridge a non-image drop explains why', () => {
    render(<Composer cwd="/repo" onSubmit={vi.fn()} />);
    drop([new File(['x'], 'a.ts', { type: 'text/plain' })]);
    expect(screen.getByText(/only supported in the desktop app/)).toBeInTheDocument();
  });

  it('dropped images are attached like pasted ones', async () => {
    render(<Composer onSubmit={vi.fn()} />);
    drop([new File(['png'], 'shot.png', { type: 'image/png' })]);
    await waitFor(() => expect(screen.getByAltText('Pasted image 1')).toBeInTheDocument());
  });
});

describe('queued while running (#9)', () => {
  const ev = (seq: number, b: object) => ({ seq, at: 'x', ...b }) as any;
  const session = (state: string) => ({ id: 's1', state }) as any;

  it('a message sent while running is tagged until the turn result', () => {
    let s: UiState = { ...withItems(initialState, 's1', []), sessions: { s1: session('running') } };
    s = reduce(s, ev(1, { t: 'message.user', sessionId: 's1', text: 'also do X', imageCount: 0 }));
    expect(s.items.s1[0]).toMatchObject({ kind: 'user', queued: true });
    s = reduce(s, ev(2, { t: 'turn.finished', sessionId: 's1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, durationMs: 1, isError: false }));
    expect(s.items.s1[0]).toMatchObject({ kind: 'user', queued: false });
  });

  it('a message sent while idle is not tagged', () => {
    let s: UiState = { ...withItems(initialState, 's1', []), sessions: { s1: session('idle') } };
    s = reduce(s, ev(1, { t: 'message.user', sessionId: 's1', text: 'hi', imageCount: 0 }));
    expect(s.items.s1[0]).not.toHaveProperty('queued');
  });

  it('the composer says a message will wait while Claude runs', () => {
    render(<Composer onSubmit={vi.fn()} running />);
    expect(screen.getByTestId('composer-running')).toBeInTheDocument();
  });
});
