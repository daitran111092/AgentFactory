// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/api.ts', () => ({
  Api: { fsList: vi.fn() },
  fsWsUrl: () => 'ws://x/api/fs/ws?token=t',
}));
import { Api } from '../src/api.ts';
import { FileTree } from '../src/files/FileTree.tsx';
import { filesStore } from '../src/files/state.ts';

const fsList = Api.fsList as unknown as ReturnType<typeof vi.fn>;

class FakeWS {
  static all: FakeWS[] = [];
  static OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) { FakeWS.all.push(this); }
  send(s: string) { this.sent.push(s); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
}

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as never;
  vi.stubGlobal('WebSocket', FakeWS);
});

const root1 = [
  { name: 'node_modules', kind: 'dir', ignored: true },
  { name: 'src', kind: 'dir', ignored: false },
  { name: 'package.json', kind: 'file', ignored: false },
];

beforeEach(() => {
  filesStore.set(() => ({ byRoot: {}, rootFor: {} }));
  FakeWS.all = [];
  fsList.mockReset();
  fsList.mockImplementation(async (_r: string, p: string) => {
    if (p === '') return { entries: root1 };
    if (p === 'src') return { entries: [{ name: 'a.ts', kind: 'file', ignored: false }] };
    return { entries: [] };
  });
});
afterEach(cleanup);

describe('FileTree', () => {
  it('renders root rows in order, dims ignored, lazy loads', async () => {
    render(<FileTree root="/r" height={300} onOpen={() => {}} />);
    await screen.findByTestId('fs-row-package.json');
    const rows = screen.getAllByTestId(/^fs-row-/).map((e) => e.getAttribute('data-testid'));
    expect(rows).toEqual(['fs-row-node_modules', 'fs-row-src', 'fs-row-package.json']);
    expect(screen.getByTestId('fs-row-node_modules').className).toContain('is-ignored');
    expect(fsList).toHaveBeenCalledTimes(1);
    expect(fsList).toHaveBeenCalledWith('/r', '');
  });

  it('click dir loads children and stores expanded', async () => {
    render(<FileTree root="/r" height={300} onOpen={() => {}} />);
    fireEvent.click(await screen.findByTestId('fs-row-src'));
    await screen.findByTestId('fs-row-src/a.ts');
    expect(fsList).toHaveBeenCalledWith('/r', 'src');
    expect(filesStore.get().byRoot['/r'].expanded).toContain('src');
  });

  it('shows catppuccin icons, folder icon opens on expand', async () => {
    render(<FileTree root="/r" height={300} onOpen={() => {}} />);
    const icon = (id: string) => screen.getByTestId(`fs-row-${id}`).querySelector('svg')?.getAttribute('data-icon');
    await screen.findByTestId('fs-row-package.json');
    expect(icon('package.json')).toBe('package-json');
    expect(icon('src')).toBe('folder-src');
    fireEvent.click(screen.getByTestId('fs-row-src'));
    await screen.findByTestId('fs-row-src/a.ts');
    expect(icon('src')).toBe('folder-src-open');
    expect(icon('src/a.ts')).toBe('typescript');
  });

  it('click opens preview, double-click pins', async () => {
    const onOpen = vi.fn();
    render(<FileTree root="/r" height={300} onOpen={onOpen} />);
    const row = await screen.findByTestId('fs-row-package.json');
    fireEvent.click(row);
    expect(onOpen).toHaveBeenLastCalledWith('package.json', false);
    fireEvent.doubleClick(row);
    expect(onOpen).toHaveBeenLastCalledWith('package.json', true);
  });

  it('shows truncated row', async () => {
    fsList.mockResolvedValueOnce({ entries: root1, truncated: 7 });
    render(<FileTree root="/r" height={300} onOpen={() => {}} />);
    expect(await screen.findByText('… còn 7 mục')).toBeTruthy();
  });

  it('reloads a dir on a watch change frame', async () => {
    render(<FileTree root="/r" height={300} onOpen={() => {}} />);
    await screen.findByTestId('fs-row-package.json');
    const ws = FakeWS.all[0];
    act(() => ws.open());
    expect(JSON.parse(ws.sent.at(-1)!)).toEqual({ watch: [{ root: '/r', dirs: [''], files: [] }] });
    fsList.mockResolvedValueOnce({ entries: [...root1, { name: 'new.txt', kind: 'file', ignored: false }] });
    act(() => ws.onmessage?.({ data: JSON.stringify({ changed: [{ root: '/r', path: '', kind: 'dir' }] }) }));
    await waitFor(() => expect(screen.getByTestId('fs-row-new.txt')).toBeTruthy());
  });

  it('keyboard ArrowRight on a dir loads children and stores expanded; Enter opens a file', async () => {
    const onOpen = vi.fn();
    render(<FileTree root="/r" height={300} onOpen={onOpen} />);
    const row = await screen.findByTestId('fs-row-src');
    const tree = row.closest('[role="tree"]') as HTMLElement;
    fireEvent.click(screen.getByTestId('fs-row-package.json'));
    fireEvent.keyDown(tree, { key: 'ArrowUp' });
    fireEvent.keyDown(tree, { key: 'ArrowRight' });
    await screen.findByTestId('fs-row-src/a.ts');
    expect(fsList).toHaveBeenCalledWith('/r', 'src');
    expect(filesStore.get().byRoot['/r'].expanded).toContain('src');
    onOpen.mockClear();
    fireEvent.keyDown(tree, { key: 'ArrowDown' });
    fireEvent.keyDown(tree, { key: 'ArrowDown' });
    fireEvent.keyDown(tree, { key: ' ' });
    expect(onOpen).toHaveBeenCalledWith('package.json', false);
  });

  it('late response from the old root does not blank the new tree', async () => {
    let resolveOld: (v: unknown) => void = () => {};
    fsList.mockImplementation((r: string) => r === '/old'
      ? new Promise((res) => { resolveOld = res; })
      : Promise.resolve({ entries: root1 }));
    const { rerender } = render(<FileTree root="/old" height={300} onOpen={() => {}} />);
    rerender(<FileTree root="/new" height={300} onOpen={() => {}} />);
    await screen.findByTestId('fs-row-package.json');
    await act(async () => { resolveOld({ entries: [{ name: 'old.txt', kind: 'file', ignored: false }] }); });
    expect(screen.getByTestId('fs-row-package.json')).toBeTruthy();
    expect(screen.queryByTestId('fs-row-old.txt')).toBeNull();
  });

  it('a reload requested while in flight re-runs afterwards', async () => {
    let resolveFirst: (v: unknown) => void = () => {};
    fsList.mockReset();
    fsList.mockImplementationOnce(() => new Promise((res) => { resolveFirst = res; }));
    fsList.mockResolvedValue({ entries: [...root1, { name: 'late.txt', kind: 'file', ignored: false }] });
    render(<FileTree root="/r" height={300} onOpen={() => {}} />);
    const ws = FakeWS.all[0];
    act(() => ws.open());
    act(() => ws.onmessage?.({ data: JSON.stringify({ changed: [{ root: '/r', path: '', kind: 'dir' }] }) }));
    expect(fsList).toHaveBeenCalledTimes(1);
    await act(async () => { resolveFirst({ entries: root1 }); });
    await waitFor(() => expect(fsList).toHaveBeenCalledTimes(2));
    await screen.findByTestId('fs-row-late.txt');
  });

  it('failing expanded dir is dropped from expanded and not retried; root failure shows a message', async () => {
    filesStore.set(() => ({ byRoot: { '/r': { expanded: ['src'], tabs: [], active: null } }, rootFor: {} }));
    fsList.mockImplementation(async (_r: string, p: string) => {
      if (p === 'src') throw new Error('gone');
      return { entries: root1 };
    });
    render(<FileTree root="/r" height={300} onOpen={() => {}} />);
    await waitFor(() => expect(filesStore.get().byRoot['/r'].expanded).not.toContain('src'));
    await new Promise((r) => setTimeout(r, 30));
    expect(fsList.mock.calls.filter((c) => c[1] === 'src')).toHaveLength(1);
    cleanup();
    fsList.mockRejectedValue(new Error('boom'));
    render(<FileTree root="/bad" height={300} onOpen={() => {}} />);
    expect(await screen.findByText('boom')).toBeTruthy();
  });

  it('one expand lists that dir exactly once', async () => {
    render(<FileTree root="/r" height={300} onOpen={() => {}} />);
    fireEvent.click(await screen.findByTestId('fs-row-src'));
    await screen.findByTestId('fs-row-src/a.ts');
    await new Promise((r) => setTimeout(r, 30));
    expect(fsList.mock.calls.filter((c) => c[1] === 'src')).toHaveLength(1);
  });

  it('open state does not leak to a new root with a same-named dir', async () => {
    const { rerender } = render(<FileTree root="/a" height={300} onOpen={() => {}} />);
    fireEvent.click(await screen.findByTestId('fs-row-src'));
    await screen.findByTestId('fs-row-src/a.ts');
    expect(screen.getByTestId('fs-row-src').textContent).toContain('▾');
    rerender(<FileTree root="/b" height={300} onOpen={() => {}} />);
    await waitFor(() => expect(fsList).toHaveBeenCalledWith('/b', ''));
    await screen.findByTestId('fs-row-src');
    await new Promise((r) => setTimeout(r, 30));
    expect(filesStore.get().byRoot['/b']?.expanded ?? []).not.toContain('src');
    expect(screen.getByTestId('fs-row-src').textContent).toContain('▸');
    expect(fsList).not.toHaveBeenCalledWith('/b', 'src');
  });

  it('marks symlinks with ↪', async () => {
    fsList.mockResolvedValueOnce({ entries: [
      { name: 'link', kind: 'symlink', target: 'file', ignored: false },
      { name: 'plain.txt', kind: 'file', ignored: false },
    ] });
    render(<FileTree root="/r" height={300} onOpen={() => {}} />);
    const row = await screen.findByTestId('fs-row-link');
    expect(row.className).toContain('is-symlink');
    expect(row.textContent).toContain('↪');
    expect(screen.getByTestId('fs-row-plain.txt').textContent).not.toContain('↪');
  });
});
