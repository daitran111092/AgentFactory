// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/files/MonacoView.tsx', () => ({
  default: ({ content }: { content: string }) => <pre data-testid="monaco">{content}</pre>,
}));
vi.mock('../src/api.ts', () => {
  class ApiError extends Error { constructor(public status: number, m: string) { super(m); } }
  class ConflictError extends Error { constructor(public mtimeMs: number) { super('conflict'); } }
  return { Api: { fsRoots: vi.fn(), fsList: vi.fn(), fsRead: vi.fn(), listProjects: vi.fn(), writeFile: vi.fn() }, ApiError, ConflictError, fsWsUrl: () => 'ws://x' };
});
vi.mock('../src/files/useFsWatch.ts', () => ({ useFsWatch: () => {} }));
import { Api } from '../src/api.ts';
import { FilesPane } from '../src/files/FilesPane.tsx';
import { editBuffer, filesStore } from '../src/files/state.ts';
import { openFileRequest, requestOpenFile } from '../src/files/openRequest.ts';
import { store } from '../src/state/store.ts';

const fsRoots = Api.fsRoots as unknown as ReturnType<typeof vi.fn>;
const fsList = Api.fsList as unknown as ReturnType<typeof vi.fn>;
const fsRead = Api.fsRead as unknown as ReturnType<typeof vi.fn>;
const listProjects = Api.listProjects as unknown as ReturnType<typeof vi.fn>;
const writeFile = Api.writeFile as unknown as ReturnType<typeof vi.fn>;

beforeAll(() => {
  // Report a laid-out box so FileTree gets a real height (jsdom has no layout).
  globalThis.ResizeObserver = class {
    constructor(private cb: ResizeObserverCallback) {}
    observe(el: Element) { this.cb([{ target: el, contentRect: { height: 400, width: 300 } } as unknown as ResizeObserverEntry], this as never); }
    unobserve() {}
    disconnect() {}
  } as never;
});

const roots = (o: object = {}) => ({
  roots: [
    { path: '/p', label: 'p', kind: 'cwd', exists: true },
    { path: '/p/app', label: 'app', kind: 'repo', exists: true },
  ],
  recent: '/p/app',
  recentFile: '/p/app/src/a.ts',
  ...o,
});

beforeEach(() => {
  localStorage.clear();
  filesStore.set(() => ({ byRoot: {}, rootFor: {} }));
  fsRoots.mockReset().mockResolvedValue(roots());
  fsRead.mockReset().mockResolvedValue({ content: 'x', size: 1, truncated: false, binary: false });
  listProjects.mockReset().mockResolvedValue([
    { id: 'A', root: '/proj/a', name: 'Alpha', visible: true },
    { id: 'H', root: '/proj/h', name: 'Hidden', visible: false },
  ]);
  fsList.mockReset().mockImplementation(async (_r: string, p: string) =>
    p === '' ? { entries: [{ name: 'README.md', kind: 'file', ignored: false }] } : { entries: [] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('FilesPane', () => {
  it('session: root = cwd, first show reveals the recent file', async () => {
    render(<FilesPane sessionId="s1" variant="full" />);
    await waitFor(() => expect(filesStore.get().rootFor.s1).toBe('/p'));
    expect(fsRoots).toHaveBeenCalledWith('s1');
    const ex = filesStore.get().byRoot['/p'].expanded;
    expect(ex).toContain('app');
    expect(ex).toContain('app/src');
    await waitFor(() => expect(fsList).toHaveBeenCalledWith('/p', ''));
  });

  it('session: recent outside cwd (sibling worktree) becomes the initial root (R2)', async () => {
    fsRoots.mockResolvedValue(roots({
      roots: [
        { path: '/p', label: 'p', kind: 'cwd', exists: true },
        { path: '/w', label: 'w', kind: 'worktree', exists: true },
      ],
      recent: '/w', recentFile: '/w/lib/b.ts',
    }));
    render(<FilesPane sessionId="s1" variant="full" />);
    await waitFor(() => expect(filesStore.get().rootFor.s1).toBe('/w'));
    expect(filesStore.get().byRoot['/w'].expanded).toEqual(['lib']);
    const opts = [...(screen.getByTestId('files-root') as HTMLSelectElement).options].map((o) => o.value);
    expect(opts[0]).toBe('/p'); // cwd stays first in the jump list
  });

  it('first show only: a later show keeps the chosen root and does not re-reveal', async () => {
    filesStore.set(() => ({ byRoot: { '/p/app': { expanded: [], tabs: [], active: null } }, rootFor: { s1: '/p/app' } }));
    render(<FilesPane sessionId="s1" variant="full" />);
    await waitFor(() => expect(fsRoots).toHaveBeenCalled());
    await waitFor(() => expect(fsList).toHaveBeenCalledWith('/p/app', ''));
    expect(filesStore.get().rootFor.s1).toBe('/p/app');
    expect(filesStore.get().byRoot['/p']).toBeUndefined();
    expect(filesStore.get().byRoot['/p/app'].expanded).toEqual([]);
  });

  it('root dropdown marks recent with ● and switching sets rootFor', async () => {
    render(<FilesPane sessionId="s1" variant="full" />);
    const sel = (await screen.findByTestId('files-root')) as HTMLSelectElement;
    await waitFor(() => expect(sel.value).toBe('/p'));
    expect([...sel.options].map((o) => o.textContent)).toEqual(['p', 'app ●']);
    fireEvent.change(sel, { target: { value: '/p/app' } });
    expect(filesStore.get().rootFor.s1).toBe('/p/app');
    await waitFor(() => expect([...sel.options].map((o) => o.textContent)).toEqual(['p', 'app']));
  });

  it('re-fetches roots every 10 s while shown', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { unmount } = render(<FilesPane sessionId="s1" variant="panel" />);
    await waitFor(() => expect(fsRoots).toHaveBeenCalledTimes(1));
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(fsRoots).toHaveBeenCalledTimes(2);
    unmount();
    await act(async () => { vi.advanceTimersByTime(20_000); });
    expect(fsRoots).toHaveBeenCalledTimes(2);
  });

  it('a roots poll with unchanged data does not re-render the pane', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const onRender = vi.fn();
    render(<Profiler id="pane" onRender={onRender}><FilesPane sessionId="s1" variant="panel" /></Profiler>);
    await screen.findByTestId('fs-row-README.md');
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    onRender.mockClear();
    fsRoots.mockResolvedValue(roots()); // equal content, new object
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(fsRoots).toHaveBeenCalledTimes(2);
    expect(onRender).not.toHaveBeenCalled();
    fsRoots.mockResolvedValue(roots({ recent: '/p' }));
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(onRender).toHaveBeenCalled();
  });

  it('no session: asks to pick a project, then shows its tree', async () => {
    render(<FilesPane sessionId={null} variant="full" />);
    expect(screen.getByText('Choose a project to view files')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /Alpha/ }));
    expect(screen.queryByRole('button', { name: /Hidden/ })).toBeNull();
    expect(filesStore.get().rootFor.none).toBe('/proj/a');
    await screen.findByTestId('fs-row-README.md');
    expect(fsList).toHaveBeenCalledWith('/proj/a', '');
    expect(fsRoots).not.toHaveBeenCalled();
  });

  it('full and panel share one state: a tab opened in full is still active in panel', async () => {
    const { unmount } = render(<FilesPane sessionId="s1" variant="full" />);
    fireEvent.doubleClick(await screen.findByTestId('fs-row-README.md'));
    await screen.findByRole('tab');
    unmount();
    render(<FilesPane sessionId="s1" variant="panel" />);
    const tab = await screen.findByRole('tab');
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(tab.textContent).toContain('README.md');
    expect(screen.getByTestId('files-pane-panel')).toBeTruthy();
  });

  it('Cmd+S with focus in the tree saves the active dirty tab and blocks the browser dialog', async () => {
    filesStore.set(() => ({ byRoot: { '/p': { expanded: [], tabs: [{ path: 'README.md', preview: false }], active: 'README.md' } }, rootFor: { s1: '/p' } }));
    writeFile.mockReset().mockResolvedValue({ mtimeMs: 9, size: 3 });
    render(<FilesPane sessionId="s1" variant="full" />);
    const row = await screen.findByTestId('fs-row-README.md');
    const clean = new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true });
    act(() => { row.dispatchEvent(clean); });
    expect(clean.defaultPrevented).toBe(true);
    expect(writeFile).not.toHaveBeenCalled();
    act(() => editBuffer('/p', 'README.md', 'new', { content: 'x', mtimeMs: 5 }));
    const ev = new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true });
    act(() => { row.dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(true);
    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(writeFile).toHaveBeenCalledWith('/p', 'README.md', 'new', 5);
  });
});

describe('FilesPane · show a file from Chat', () => {
  const active = (root: string) => filesStore.get().byRoot[root]?.active;

  it('opens a path of this session (absolute or cwd-relative) in the root holding it, revealed', async () => {
    render(<FilesPane sessionId="s1" variant="full" />);
    await waitFor(() => expect(filesStore.get().rootFor.s1).toBe('/p'));
    act(() => requestOpenFile('s1', '/p/app/src/x.ts'));
    await waitFor(() => expect(active('/p')).toBe('app/src/x.ts'));
    expect(filesStore.get().byRoot['/p'].expanded).toEqual(expect.arrayContaining(['app', 'app/src']));
    expect(filesStore.get().byRoot['/p'].tabs.find((t) => t.path === 'app/src/x.ts')?.preview).toBe(false);
    expect(openFileRequest()).toBeNull();
    act(() => requestOpenFile('s1', 'README.md'));
    await waitFor(() => expect(active('/p')).toBe('README.md'));
  });

  it('switches to another root of the session when the current one does not hold the file', async () => {
    fsRoots.mockResolvedValue(roots({ roots: [
      { path: '/p', label: 'p', kind: 'cwd', exists: true }, { path: '/w', label: 'w', kind: 'worktree', exists: true },
    ], recent: null, recentFile: null }));
    render(<FilesPane sessionId="s1" variant="full" />);
    await waitFor(() => expect(filesStore.get().rootFor.s1).toBe('/p'));
    act(() => requestOpenFile('s1', '/w/lib/b.ts'));
    await waitFor(() => expect(filesStore.get().rootFor.s1).toBe('/w'));
    expect(active('/w')).toBe('lib/b.ts');
  });

  it('a path outside every root is not opened: a notice says why', async () => {
    render(<FilesPane sessionId="s1" variant="full" />);
    await waitFor(() => expect(filesStore.get().rootFor.s1).toBe('/p'));
    act(() => requestOpenFile('s1', '/etc/hosts'));
    await waitFor(() => expect(openFileRequest()).toBeNull());
    expect(store.get().notices.some((n) => n.text.includes('/etc/hosts'))).toBe(true);
    expect(filesStore.get().rootFor.s1).toBe('/p');
  });

  it("another session's request is left for that session's panel", async () => {
    render(<FilesPane sessionId="s1" variant="full" />);
    await waitFor(() => expect(filesStore.get().rootFor.s1).toBe('/p'));
    act(() => requestOpenFile('s2', '/p/a.ts'));
    await new Promise((r) => setTimeout(r, 20));
    expect(openFileRequest()?.sessionId).toBe('s2');
  });
});

describe('FilesPane · hide the tree', () => {
  it('‹ hides the tree (viewer keeps the pane), › brings it back; remembered', async () => {
    const { unmount } = render(<FilesPane sessionId="s1" variant="full" />);
    fireEvent.click(await screen.findByTestId('fs-tree-hide'));
    expect(screen.queryByTestId('files-root')).toBeNull();
    expect(localStorage.getItem('af.filesTreeHidden')).toBe('1');
    unmount();
    render(<FilesPane sessionId="s1" variant="full" />);
    fireEvent.click(await screen.findByTestId('fs-tree-show'));
    expect(await screen.findByTestId('files-root')).toBeTruthy();
    expect(localStorage.getItem('af.filesTreeHidden')).toBe('0');
  });
});
