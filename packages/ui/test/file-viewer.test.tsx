// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface MockProps { content: string; readOnly?: boolean; onChange?(v: string): void; onSave?(): void }
// Stands in for Monaco: <pre> shows the model text; the input simulates typing; Cmd/Ctrl+S on it = the editor's addCommand.
vi.mock('../src/files/MonacoView.tsx', () => ({
  default: ({ content, readOnly, onChange, onSave }: MockProps) => (
    <>
      <pre data-testid="monaco" data-readonly={String(!!readOnly)}>{content}</pre>
      <input data-testid="monaco-input" onChange={(e) => onChange?.(e.target.value)}
        onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); onSave?.(); } }} />
    </>
  ),
}));
vi.mock('../src/api.ts', () => {
  class ApiError extends Error { constructor(public status: number, m: string) { super(m); } }
  class ConflictError extends Error { constructor(public mtimeMs: number) { super('conflict'); } }
  return { Api: { fsRead: vi.fn(), writeFile: vi.fn() }, ApiError, ConflictError, fsWsUrl: () => 'ws://x' };
});
let watchCb: ((c: { root: string; path: string; kind: string }[]) => void) | null = null;
vi.mock('../src/files/useFsWatch.ts', () => ({
  useFsWatch: (_r: string, _d: string[], _f: string[], cb: typeof watchCb) => { watchCb = cb; },
}));
import { Api, ApiError, ConflictError } from '../src/api.ts';
import { FileViewer, formatBytes } from '../src/files/FileViewer.tsx';
import { filesStore } from '../src/files/state.ts';

const fsRead = Api.fsRead as unknown as ReturnType<typeof vi.fn>;
const writeFile = Api.writeFile as unknown as ReturnType<typeof vi.fn>;
const ok = (o: object = {}) => ({ content: '{"a":1}', size: 7, truncated: false, binary: false, mtimeMs: 100, ...o });

function seed(tabs: { path: string; preview: boolean }[], active: string | null) {
  filesStore.set(() => ({ byRoot: { '/r': { expanded: [], tabs, active } }, rootFor: {}, buffers: {} }));
}

beforeEach(() => { fsRead.mockReset(); writeFile.mockReset(); vi.unstubAllGlobals(); watchCb = null; seed([{ path: 'package.json', preview: true }], 'package.json'); });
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

describe('FileViewer editing', () => {
  const type = (v: string) => fireEvent.change(screen.getByTestId('monaco-input'), { target: { value: v } });
  const dirtyMark = () => screen.getByRole('tab').querySelector('.fs-tab-dirty');

  async function open(o: object = {}) {
    fsRead.mockResolvedValue(ok(o));
    render(<FileViewer root="/r" />);
    await screen.findByTestId('monaco');
  }

  it('typing marks the tab ● and pins it; Cmd+S writes with the mtime from the read; success clears ●', async () => {
    await open();
    expect(screen.getByTestId('monaco').dataset.readonly).toBe('false');
    expect(dirtyMark()).toBeNull();
    type('{"a":2}');
    expect(dirtyMark()?.textContent).toBe('●');
    expect(screen.getByRole('tab').className).not.toContain('is-preview');
    expect(screen.getByTestId('monaco').textContent).toBe('{"a":2}');
    writeFile.mockResolvedValue({ mtimeMs: 200, size: 7 });
    fireEvent.keyDown(screen.getByTestId('monaco-input'), { key: 's', metaKey: true });
    expect(writeFile).toHaveBeenCalledWith('/r', 'package.json', '{"a":2}', 100);
    await waitFor(() => expect(dirtyMark()).toBeNull());
    expect(screen.getByTestId('monaco').textContent).toBe('{"a":2}');
  });

  it('Ctrl+S anywhere in the viewer saves too and blocks the browser dialog', async () => {
    await open();
    type('X');
    writeFile.mockResolvedValue({ mtimeMs: 200, size: 1 });
    const ev = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true });
    act(() => { screen.getByRole('tab').dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(true);
    expect(writeFile).toHaveBeenCalledWith('/r', 'package.json', 'X', 100);
    await waitFor(() => expect(dirtyMark()).toBeNull());
  });

  it('409 shows the conflict banner; Giữ bản của tôi then save overwrites with the new mtime', async () => {
    await open();
    type('mine');
    writeFile.mockRejectedValueOnce(new ConflictError(150));
    fireEvent.keyDown(screen.getByTestId('monaco-input'), { key: 's', metaKey: true });
    const banner = await screen.findByTestId('fs-conflict');
    expect(banner.textContent).toBe('File đã đổi trên đĩa — Tải lại | Giữ bản của tôi');
    expect(dirtyMark()).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Giữ bản của tôi' }));
    expect(screen.queryByTestId('fs-conflict')).toBeNull();
    writeFile.mockResolvedValueOnce({ mtimeMs: 300, size: 4 });
    fireEvent.keyDown(screen.getByTestId('monaco-input'), { key: 's', metaKey: true });
    expect(writeFile).toHaveBeenLastCalledWith('/r', 'package.json', 'mine', 150);
    await waitFor(() => expect(dirtyMark()).toBeNull());
  });

  it('Tải lại discards the buffer and re-reads from disk', async () => {
    await open();
    type('mine');
    writeFile.mockRejectedValueOnce(new ConflictError(150));
    fireEvent.keyDown(screen.getByTestId('monaco-input'), { key: 's', metaKey: true });
    await screen.findByTestId('fs-conflict');
    fsRead.mockResolvedValue(ok({ content: 'theirs', mtimeMs: 150 }));
    fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
    await waitFor(() => expect(screen.getByTestId('monaco').textContent).toBe('theirs'));
    expect(dirtyMark()).toBeNull();
    expect(screen.queryByTestId('fs-conflict')).toBeNull();
  });

  it('disk change: clean tab reloads silently, dirty tab keeps the buffer and shows the banner', async () => {
    await open();
    fsRead.mockResolvedValue(ok({ content: 'disk2', mtimeMs: 120 }));
    act(() => watchCb!([{ root: '/r', path: 'package.json', kind: 'file' }]));
    await waitFor(() => expect(screen.getByTestId('monaco').textContent).toBe('disk2'));
    expect(screen.queryByTestId('fs-conflict')).toBeNull();
    type('mine');
    fsRead.mockResolvedValue(ok({ content: 'disk3', mtimeMs: 130 }));
    act(() => watchCb!([{ root: '/r', path: 'package.json', kind: 'file' }]));
    await screen.findByTestId('fs-conflict');
    expect(screen.getByTestId('monaco').textContent).toBe('mine');
  });

  it('a dirty file that grows past the read limit stays visible read-only with the conflict banner', async () => {
    await open();
    type('mine');
    fsRead.mockResolvedValue(ok({ content: 'big', truncated: true, size: 3_000_000, mtimeMs: 130 }));
    act(() => watchCb!([{ root: '/r', path: 'package.json', kind: 'file' }]));
    await screen.findByTestId('fs-conflict');
    expect(screen.getByTestId('monaco').textContent).toBe('mine');
    expect(screen.getByTestId('monaco').dataset.readonly).toBe('true');
    expect(screen.getByText(/Bản đang sửa dở/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Giữ bản của tôi' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Tải lại' })).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId('monaco-input'), { key: 's', metaKey: true });
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('non-UTF-8 (lossy) file is view-only with a note', async () => {
    await open({ lossy: true, content: 'h\uFFFDl' });
    expect(screen.getByTestId('monaco').dataset.readonly).toBe('true');
    expect(screen.getByTestId('fs-lossy').textContent).toBe('Không phải UTF-8 — chỉ xem');
    fireEvent.keyDown(screen.getByTestId('monaco-input'), { key: 's', metaKey: true });
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('lossy markdown has no Sửa', async () => {
    seed([{ path: 'l-edit.md', preview: false }], 'l-edit.md');
    fsRead.mockResolvedValue(ok({ content: '# T', lossy: true }));
    render(<FileViewer root="/r" />);
    await screen.findByTestId('fs-md-view');
    expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull();
  });

  it('Cmd+S saves the tab on screen while the newly selected tab is still reading', async () => {
    seed([{ path: 'a.ts', preview: false }, { path: 'b.ts', preview: false }], 'a.ts');
    fsRead.mockResolvedValueOnce(ok({ content: 'A' }));
    render(<FileViewer root="/r" />);
    await screen.findByTestId('monaco');
    type('mine');
    fsRead.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.click(screen.getByText('b.ts'));
    writeFile.mockResolvedValue({ mtimeMs: 200, size: 4 });
    const ev = new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true });
    act(() => { screen.getAllByRole('tab')[1]!.dispatchEvent(ev); });
    expect(writeFile).toHaveBeenCalledWith('/r', 'a.ts', 'mine', 100);
  });

  it('other save errors show inline and keep the tab dirty', async () => {
    await open();
    type('mine');
    writeFile.mockRejectedValueOnce(new ApiError(413, 'too large'));
    fireEvent.keyDown(screen.getByTestId('monaco-input'), { key: 's', metaKey: true });
    expect((await screen.findByTestId('fs-save-error')).textContent).toContain('too large');
    expect(dirtyMark()).not.toBeNull();
  });

  it('edits survive switching tabs', async () => {
    seed([{ path: 'a.ts', preview: false }, { path: 'b.ts', preview: false }], 'a.ts');
    fsRead.mockImplementation(async (_r: string, p: string) => ok({ content: p === 'a.ts' ? 'A' : 'B' }));
    render(<FileViewer root="/r" />);
    await screen.findByTestId('monaco');
    type('A edited');
    fireEvent.click(screen.getByText('b.ts'));
    await waitFor(() => expect(screen.getByTestId('monaco').textContent).toBe('B'));
    fireEvent.click(screen.getByText('a.ts'));
    await waitFor(() => expect(fsRead).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.getByTestId('monaco').textContent).toBe('A edited'));
    expect(screen.queryByTestId('fs-conflict')).toBeNull();
  });

  it('closing a dirty tab asks; cancel keeps the tab', async () => {
    await open();
    type('mine');
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    fireEvent.click(screen.getByLabelText('Đóng package.json'));
    expect(confirm).toHaveBeenCalledWith('Bỏ thay đổi chưa lưu?');
    expect(screen.getByRole('tab')).toBeTruthy();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByLabelText('Đóng package.json'));
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('beforeunload is blocked while a tab is dirty', async () => {
    await open();
    const clean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
    type('mine');
    const dirty = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });

  it('beforeunload still blocks after the viewer is unmounted while a tab is dirty', async () => {
    fsRead.mockResolvedValue(ok());
    const { unmount } = render(<FileViewer root="/r" />);
    await screen.findByTestId('monaco');
    type('mine');
    unmount();
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
  });

  it('a read that started before the save and lands after it does not flash old text or a conflict', async () => {
    await open();
    type('mine');
    let resolveRead: (v: unknown) => void = () => {};
    fsRead.mockImplementationOnce(() => new Promise((res) => { resolveRead = res; }));
    act(() => watchCb!([{ root: '/r', path: 'package.json', kind: 'file' }]));
    writeFile.mockResolvedValue({ mtimeMs: 200, size: 4 });
    fireEvent.keyDown(screen.getByTestId('monaco-input'), { key: 's', metaKey: true });
    await waitFor(() => expect(dirtyMark()).toBeNull());
    await act(async () => { resolveRead(ok({ content: 'old', mtimeMs: 100 })); });
    expect(screen.getByTestId('monaco').textContent).toBe('mine');
    expect(screen.queryByTestId('fs-conflict')).toBeNull();
  });

  it('file deleted on disk under unsaved edits: notice plus the edits, read-only', async () => {
    await open();
    type('mine');
    fsRead.mockRejectedValue(new ApiError(404, 'nf'));
    act(() => watchCb!([{ root: '/r', path: 'package.json', kind: 'file' }]));
    expect(await screen.findByText('File đã bị xoá')).toBeTruthy();
    expect(screen.getByTestId('monaco').textContent).toBe('mine');
    expect(screen.getByTestId('monaco').dataset.readonly).toBe('true');
  });

  it('truncated file stays view-only', async () => {
    await open({ truncated: true, size: 14_680_064 });
    expect(screen.getByTestId('monaco').dataset.readonly).toBe('true');
  });

  it('binary file stays view-only (no editor, no Sửa)', async () => {
    fsRead.mockResolvedValue(ok({ binary: true, content: '' }));
    render(<FileViewer root="/r" />);
    await screen.findByText(/File nhị phân/);
    expect(screen.queryByTestId('monaco')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull();
  });

  it('markdown: Sửa switches to the editor; edits render back in Xem', async () => {
    seed([{ path: 'doc-edit.md', preview: false }], 'doc-edit.md');
    fsRead.mockResolvedValue(ok({ content: '# Title' }));
    render(<FileViewer root="/r" />);
    await screen.findByTestId('fs-md-view');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa' }));
    await screen.findByTestId('monaco');
    type('# Changed');
    fireEvent.click(screen.getByTestId('fs-mode-view'));
    expect((await screen.findByTestId('fs-md-view')).textContent).toContain('Changed');
  });

  it('truncated markdown has no Sửa', async () => {
    seed([{ path: 'big-edit.md', preview: false }], 'big-edit.md');
    fsRead.mockResolvedValue(ok({ content: '# T', truncated: true, size: 2_000_000 }));
    render(<FileViewer root="/r" />);
    await screen.findByTestId('fs-md-view');
    expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull();
  });
});
