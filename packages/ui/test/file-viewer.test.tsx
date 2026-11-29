// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/files/MonacoView.tsx', () => ({
  default: ({ content }: { content: string }) => <pre data-testid="monaco">{content}</pre>,
}));
vi.mock('../src/api.ts', () => {
  class ApiError extends Error { constructor(public status: number, m: string) { super(m); } }
  return { Api: { fsRead: vi.fn() }, ApiError, fsWsUrl: () => 'ws://x' };
});
let watchCb: ((c: { root: string; path: string; kind: string }[]) => void) | null = null;
vi.mock('../src/files/useFsWatch.ts', () => ({
  useFsWatch: (_r: string, _d: string[], _f: string[], cb: typeof watchCb) => { watchCb = cb; },
}));
import { Api, ApiError } from '../src/api.ts';
import { FileViewer, formatBytes } from '../src/files/FileViewer.tsx';
import { filesStore } from '../src/files/state.ts';

const fsRead = Api.fsRead as unknown as ReturnType<typeof vi.fn>;
const ok = (o: object = {}) => ({ content: '{"a":1}', size: 7, truncated: false, binary: false, ...o });

function seed(tabs: { path: string; preview: boolean }[], active: string | null) {
  filesStore.set(() => ({ byRoot: { '/r': { expanded: [], tabs, active } }, rootFor: {} }));
}

beforeEach(() => { fsRead.mockReset(); watchCb = null; seed([{ path: 'package.json', preview: true }], 'package.json'); });
afterEach(cleanup);

describe('FileViewer', () => {
  it('shows content in monaco', async () => {
    fsRead.mockResolvedValue(ok());
    render(<FileViewer root="/r" />);
    expect((await screen.findByTestId('monaco')).textContent).toBe('{"a":1}');
  });

  it('binary', async () => {
    fsRead.mockResolvedValue(ok({ binary: true, size: 2_400_000, content: '' }));
    render(<FileViewer root="/r" />);
    expect(await screen.findByText('File nhị phân · 2.3 MB — không xem được')).toBeTruthy();
    expect(screen.queryByTestId('monaco')).toBeNull();
  });

  it('truncated', async () => {
    fsRead.mockResolvedValue(ok({ truncated: true, size: 14_680_064 }));
    render(<FileViewer root="/r" />);
    expect(await screen.findByText('Đang xem 1 MB đầu / 14 MB')).toBeTruthy();
  });

  it('404 keeps tab', async () => {
    fsRead.mockRejectedValue(new ApiError(404, 'nf'));
    render(<FileViewer root="/r" />);
    expect(await screen.findByText('File đã bị xoá')).toBeTruthy();
    expect(screen.getByRole('tab')).toBeTruthy();
  });

  it('other error shows message', async () => {
    fsRead.mockRejectedValue(new ApiError(500, 'boom'));
    render(<FileViewer root="/r" />);
    expect(await screen.findByText('boom')).toBeTruthy();
  });

  it('preview tab: pin on double-click, close on x', async () => {
    fsRead.mockResolvedValue(ok());
    render(<FileViewer root="/r" />);
    const tab = screen.getByRole('tab');
    expect(tab.className).toContain('is-preview');
    fireEvent.doubleClick(tab);
    expect(screen.getByRole('tab').className).not.toContain('is-preview');
    fireEvent.click(screen.getByLabelText('Đóng package.json'));
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('re-reads on watch event for the active file', async () => {
    fsRead.mockResolvedValueOnce(ok());
    render(<FileViewer root="/r" />);
    await screen.findByTestId('monaco');
    fsRead.mockResolvedValueOnce(ok({ content: '{"a":2}' }));
    act(() => watchCb!([{ root: '/r', path: 'package.json', kind: 'file' }]));
    await waitFor(() => expect(fsRead).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('monaco').textContent).toBe('{"a":2}'));
  });

  it('inactive tab marked dirty, re-read when selected', async () => {
    seed([{ path: 'a.ts', preview: false }, { path: 'b.ts', preview: false }], 'a.ts');
    fsRead.mockResolvedValue(ok());
    render(<FileViewer root="/r" />);
    await screen.findByTestId('monaco');
    act(() => watchCb!([{ root: '/r', path: 'b.ts', kind: 'file' }]));
    expect(fsRead).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('b.ts'));
    await waitFor(() => expect(fsRead).toHaveBeenCalledTimes(2));
  });

  it('switching tabs keeps the editor mounted with the old text until the new read lands', async () => {
    seed([{ path: 'a.ts', preview: false }, { path: 'b.ts', preview: false }], 'a.ts');
    fsRead.mockResolvedValueOnce(ok({ content: 'A' }));
    render(<FileViewer root="/r" />);
    const el = await screen.findByTestId('monaco');
    expect(el.textContent).toBe('A');
    let resolveB: (v: unknown) => void = () => {};
    fsRead.mockImplementationOnce(() => new Promise((res) => { resolveB = res; }));
    fireEvent.click(screen.getByText('b.ts'));
    expect(screen.getByTestId('monaco')).toBe(el);
    expect(el.textContent).toBe('A');
    await act(async () => { resolveB(ok({ content: 'B' })); });
    expect(screen.getByTestId('monaco')).toBe(el);
    expect(el.textContent).toBe('B');
  });

  it('a gone file replaces the kept editor', async () => {
    seed([{ path: 'a.ts', preview: false }, { path: 'b.ts', preview: false }], 'a.ts');
    fsRead.mockResolvedValueOnce(ok({ content: 'A' }));
    render(<FileViewer root="/r" />);
    await screen.findByTestId('monaco');
    fsRead.mockRejectedValueOnce(new ApiError(404, 'nf'));
    fireEvent.click(screen.getByText('b.ts'));
    expect(await screen.findByText('File đã bị xoá')).toBeTruthy();
    expect(screen.queryByTestId('monaco')).toBeNull();
  });

  it('a root change with the same path does not show the old root\'s text', async () => {
    fsRead.mockResolvedValueOnce(ok({ content: 'OLD' }));
    const { rerender } = render(<FileViewer root="/r" />);
    expect((await screen.findByTestId('monaco')).textContent).toBe('OLD');
    filesStore.set((s) => ({ ...s, byRoot: { ...s.byRoot, '/r2': { expanded: [], tabs: [{ path: 'package.json', preview: true }], active: 'package.json' } } }));
    let resolveNew: (v: unknown) => void = () => {};
    fsRead.mockImplementationOnce(() => new Promise((res) => { resolveNew = res; }));
    rerender(<FileViewer root="/r2" />);
    expect(screen.queryByTestId('monaco')).toBeNull();
    await act(async () => { resolveNew(ok({ content: 'NEW' })); });
    expect(screen.getByTestId('monaco').textContent).toBe('NEW');
  });

  it('formatBytes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(14 * 1024)).toBe('14 KB');
    expect(formatBytes(2_400_000)).toBe('2.3 MB');
  });
});
