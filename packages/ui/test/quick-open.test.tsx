// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/files/MonacoView.tsx', () => ({
  default: ({ content }: { content: string }) => <pre data-testid="monaco">{content}</pre>,
}));
vi.mock('../src/api.ts', () => {
  class ApiError extends Error { constructor(public status: number, m: string) { super(m); } }
  return { Api: { fsRoots: vi.fn(), fsList: vi.fn(), fsRead: vi.fn(), fsFiles: vi.fn(), listProjects: vi.fn() }, ApiError, fsWsUrl: () => 'ws://x' };
});
vi.mock('../src/files/useFsWatch.ts', () => ({ useFsWatch: () => {} }));
import { Api } from '../src/api.ts';
import { FilesPane } from '../src/files/FilesPane.tsx';
import { filesStore } from '../src/files/state.ts';
import { clearQuickOpen, requestQuickOpen } from '../src/files/quickOpen.ts';

const fsRoots = Api.fsRoots as unknown as ReturnType<typeof vi.fn>;
const fsList = Api.fsList as unknown as ReturnType<typeof vi.fn>;
const fsRead = Api.fsRead as unknown as ReturnType<typeof vi.fn>;
const fsFiles = Api.fsFiles as unknown as ReturnType<typeof vi.fn>;
const listProjects = Api.listProjects as unknown as ReturnType<typeof vi.fn>;

const FILES = ['README.md', 'package.json', 'src/app.ts', 'src/pj/index.ts'];

beforeAll(() => {
  globalThis.ResizeObserver = class {
    constructor(private cb: ResizeObserverCallback) {}
    observe(el: Element) { this.cb([{ target: el, contentRect: { height: 400, width: 300 } } as unknown as ResizeObserverEntry], this as never); }
    unobserve() {}
    disconnect() {}
  } as never;
});

// The file-list cache is module-level and keyed by root: each test uses its own root.
let n = 0;
let root = '';
beforeEach(() => {
  root = `/qo${++n}`;
  clearQuickOpen();
  filesStore.set(() => ({ byRoot: {}, rootFor: { s1: root } }));
  fsRoots.mockReset().mockResolvedValue({ roots: [{ path: root, label: 'r', kind: 'cwd', exists: true }], recent: null, recentFile: null });
  fsList.mockReset().mockResolvedValue({ entries: [] });
  fsRead.mockReset().mockResolvedValue({ content: 'x', size: 1, truncated: false, binary: false });
  fsFiles.mockReset().mockResolvedValue({ files: FILES, truncated: false });
  listProjects.mockReset().mockResolvedValue([{ id: 'A', root: '/proj/qa', name: 'Alpha', visible: true }]);
});
afterEach(() => cleanup());

const items = () => screen.getAllByTestId('quick-open-item').map((e) => e.getAttribute('data-path'));
const input = () => screen.getByTestId('quick-open-input') as HTMLInputElement;
const key = (k: string) => fireEvent.keyDown(input(), { key: k });
async function openBox() {
  act(() => requestQuickOpen());
  await screen.findByTestId('quick-open');
  await waitFor(() => expect(screen.getAllByTestId('quick-open-item').length).toBeGreaterThan(0));
}

describe('Quick Open', () => {
  it('opens on request, focuses the input, ranks, Enter pins + activates the tab and closes', async () => {
    render(<FilesPane sessionId="s1" variant="full" />);
    await openBox();
    expect(screen.getByRole('dialog', { name: 'Quick open file' })).toBeTruthy();
    expect(document.activeElement).toBe(input());
    expect(input().placeholder).toBe('Search files by name…');
    expect(fsFiles).toHaveBeenCalledWith(root);
    fireEvent.change(input(), { target: { value: 'pj' } });
    expect(items()[0]).toBe('package.json');
    const first = screen.getAllByTestId('quick-open-item')[0];
    expect(first.querySelector('b')?.textContent).toBe('p'); // matched chars are bold
    key('Enter');
    expect(filesStore.get().byRoot[root].tabs).toEqual([{ path: 'package.json', preview: false }]);
    expect(filesStore.get().byRoot[root].active).toBe('package.json');
    expect(screen.queryByTestId('quick-open')).toBeNull();
  });

  it('Esc closes without opening; ↓ Enter opens the 2nd item; ↑ on the first wraps to the last', async () => {
    render(<FilesPane sessionId="s1" variant="full" />);
    await openBox();
    key('Escape');
    expect(screen.queryByTestId('quick-open')).toBeNull();
    expect(filesStore.get().byRoot[root]?.tabs ?? []).toEqual([]);

    await openBox();
    key('ArrowDown');
    key('Enter');
    expect(filesStore.get().byRoot[root].active).toBe(FILES[1]);

    await openBox();
    key('ArrowUp');
    expect(screen.getAllByTestId('quick-open-item')[FILES.length - 1].getAttribute('aria-selected')).toBe('true');
    key('Enter');
    expect(filesStore.get().byRoot[root].active).toBe(FILES[FILES.length - 1]);
  });

  it('keys during an IME composition (Telex) are ignored: Enter commits the text, opens nothing', async () => {
    render(<FilesPane sessionId="s1" variant="full" />);
    await openBox();
    fireEvent.keyDown(input(), { key: 'ArrowDown', isComposing: true });
    expect(screen.getAllByTestId('quick-open-item')[0].getAttribute('aria-selected')).toBe('true');
    expect(fireEvent.keyDown(input(), { key: 'Enter', isComposing: true })).toBe(true);
    expect(screen.queryByTestId('quick-open')).not.toBeNull();
    expect(filesStore.get().byRoot[root]?.tabs ?? []).toEqual([]);
    key('Enter');
    expect(filesStore.get().byRoot[root].active).toBe(FILES[0]);
  });

  it('click opens the item; mousedown outside closes', async () => {
    render(<FilesPane sessionId="s1" variant="full" />);
    await openBox();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('quick-open')).toBeNull();
    await openBox();
    fireEvent.click(screen.getAllByTestId('quick-open-item')[2]);
    expect(filesStore.get().byRoot[root].active).toBe(FILES[2]);
    expect(screen.queryByTestId('quick-open')).toBeNull();
  });

  it('empty query: open tabs first (active first), then the rest of the files', async () => {
    filesStore.set((s) => ({ ...s, byRoot: { [root]: { expanded: [], tabs: [{ path: 'src/app.ts', preview: false }, { path: 'src/pj/index.ts', preview: true }], active: 'src/pj/index.ts' } } }));
    render(<FilesPane sessionId="s1" variant="full" />);
    await openBox();
    expect(items()).toEqual(['src/pj/index.ts', 'src/app.ts', 'README.md', 'package.json']);
  });

  it('second open on the same root shows the cached list at once and still refreshes', async () => {
    render(<FilesPane sessionId="s1" variant="full" />);
    await openBox();
    key('Escape');
    let release: (v: unknown) => void = () => {};
    fsFiles.mockReturnValueOnce(new Promise((r) => { release = r; }));
    act(() => requestQuickOpen());
    expect(items()).toEqual(FILES); // synchronously, from the cache
    expect(fsFiles).toHaveBeenCalledTimes(2);
    await act(async () => { release({ files: ['new.ts'], truncated: true }); });
    expect(items()).toEqual(['new.ts']);
    expect(screen.getByText('Only searching the first 50,000 files')).toBeTruthy();
  });

  it('loading, no-match and error rows', async () => {
    let fail: (e: Error) => void = () => {};
    fsFiles.mockReturnValueOnce(new Promise((_, rej) => { fail = rej; }));
    render(<FilesPane sessionId="s1" variant="full" />);
    act(() => requestQuickOpen());
    await screen.findByText('Loading file list…');
    await act(async () => { fail(new Error('boom')); });
    expect(screen.getByText('boom')).toBeTruthy();
    key('Escape');
    await openBox();
    fireEvent.change(input(), { target: { value: 'zzzz' } });
    expect(screen.getByText('No matching files')).toBeTruthy();
  });

  it('Esc / outside close returns focus to where it was', async () => {
    render(<><button type="button" data-testid="before">x</button><FilesPane sessionId="s1" variant="full" /></>);
    await screen.findByTestId('files-root');
    const before = screen.getByTestId('before');
    before.focus();
    await openBox();
    expect(document.activeElement).toBe(input());
    key('Escape');
    expect(document.activeElement).toBe(before);
    await openBox();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('quick-open')).toBeNull();
    expect(document.activeElement).toBe(before);
  });

  it('choosing a file (Enter or click) does not hand focus back to the old element', async () => {
    render(<><button type="button" data-testid="before">x</button><FilesPane sessionId="s1" variant="full" /></>);
    await screen.findByTestId('files-root');
    const before = screen.getByTestId('before');
    before.focus();
    await openBox();
    key('Enter');
    expect(screen.queryByTestId('quick-open')).toBeNull();
    expect(document.activeElement).not.toBe(before);
    before.focus();
    await openBox();
    fireEvent.click(screen.getAllByTestId('quick-open-item')[1]);
    expect(screen.queryByTestId('quick-open')).toBeNull();
    expect(document.activeElement).not.toBe(before);
  });

  it('a second request while open re-focuses and selects the input', async () => {
    render(<FilesPane sessionId="s1" variant="full" />);
    await openBox();
    fireEvent.change(input(), { target: { value: 'pj' } });
    input().blur();
    expect(document.activeElement).not.toBe(input());
    act(() => requestQuickOpen());
    expect(document.activeElement).toBe(input());
    expect([input().selectionStart, input().selectionEnd]).toEqual([0, 2]);
  });

  it('a pending request dies with its pane: no box pops up in a later pane', async () => {
    filesStore.set(() => ({ byRoot: {}, rootFor: {} }));
    const first = render(<FilesPane sessionId={null} variant="full" />);
    act(() => requestQuickOpen());
    first.unmount();
    render(<FilesPane sessionId="s1" variant="full" />);
    await screen.findByTestId('files-root');
    expect(screen.queryByTestId('quick-open')).toBeNull();
  });

  it('no root yet (project picker): the request waits, then opens once a project is picked', async () => {
    filesStore.set(() => ({ byRoot: {}, rootFor: {} }));
    render(<FilesPane sessionId={null} variant="full" />);
    act(() => requestQuickOpen());
    expect(screen.queryByTestId('quick-open')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: /Alpha/ }));
    await screen.findByTestId('quick-open');
    expect(fsFiles).toHaveBeenCalledWith('/proj/qa');
  });
});
