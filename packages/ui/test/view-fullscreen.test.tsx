// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/files/MonacoView.tsx', () => ({
  default: ({ content }: { content: string }) => <pre data-testid="monaco">{content}</pre>,
}));
vi.mock('../src/api.ts', () => {
  class ApiError extends Error { constructor(public status: number, m: string) { super(m); } }
  return { Api: { fsRead: vi.fn() }, ApiError, fsWsUrl: () => 'ws://x' };
});
vi.mock('../src/files/useFsWatch.ts', () => ({ useFsWatch: () => {} }));
import { Api } from '../src/api.ts';
import { FileViewer } from '../src/files/FileViewer.tsx';
import { filesStore } from '../src/files/state.ts';

const fsRead = Api.fsRead as unknown as ReturnType<typeof vi.fn>;
let n = 0;
let root = '/f0';
function open(path: string, content: string) {
  root = `/f${++n}`;
  filesStore.set(() => ({ byRoot: { [root]: { expanded: [], tabs: [{ path, preview: false }], active: path } }, rootFor: {} }));
  fsRead.mockResolvedValue({ content, size: content.length, truncated: false, binary: false });
  render(<FileViewer root={root} />);
}

beforeEach(() => {
  fsRead.mockReset();
  URL.createObjectURL = (() => 'blob:test') as typeof URL.createObjectURL;
  URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;
});
afterEach(() => {
  cleanup();
  delete (Element.prototype as { requestFullscreen?: unknown }).requestFullscreen;
  delete (document as { exitFullscreen?: unknown }).exitFullscreen;
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
});

/** Emulates the browser Fullscreen API on top of jsdom (which has none). */
function stubFullscreenApi() {
  const req = vi.fn(function (this: Element) {
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: this });
    document.dispatchEvent(new Event('fullscreenchange'));
    return Promise.resolve();
  });
  const exit = vi.fn(() => {
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
    document.dispatchEvent(new Event('fullscreenchange'));
    return Promise.resolve();
  });
  (Element.prototype as { requestFullscreen?: unknown }).requestFullscreen = req;
  (document as { exitFullscreen?: unknown }).exitFullscreen = exit;
  return { req, exit };
}

describe('fullscreen for rendered views', () => {
  it('markdown: the button puts the rendered view (with its toolbar) into browser fullscreen and back', async () => {
    const { req, exit } = stubFullscreenApi();
    open('docs/spec.md', '# Spec');
    await screen.findByTestId('fs-md-view');
    const btn = screen.getByTestId('fs-fullscreen');
    expect(btn.getAttribute('title')).toBe('Full screen (Esc to exit)');
    await act(async () => { fireEvent.click(btn); });
    expect(req).toHaveBeenCalledTimes(1);
    const target = req.mock.contexts[0] as Element;
    expect(target.contains(screen.getByTestId('fs-md-view'))).toBe(true);
    expect(target.contains(btn)).toBe(true);
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('fs-full-name').textContent).toBe('spec.md');
    await act(async () => { fireEvent.click(btn); });
    expect(exit).toHaveBeenCalledTimes(1);
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('fs-full-name')).toBeNull();
  });

  it('html: the iframe is inside the fullscreen element', async () => {
    const { req } = stubFullscreenApi();
    open('mock.HTML', '<h1>x</h1>');
    await screen.findByTestId('fs-html-view');
    await act(async () => { fireEvent.click(screen.getByTestId('fs-fullscreen')); });
    expect((req.mock.contexts[0] as Element).contains(screen.getByTestId('fs-html-view'))).toBe(true);
  });

  it('leaving fullscreen with the browser (Esc) resets the button', async () => {
    stubFullscreenApi();
    open('a.md', '# A');
    await screen.findByTestId('fs-md-view');
    const btn = screen.getByTestId('fs-fullscreen');
    await act(async () => { fireEvent.click(btn); });
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    expect(btn.getAttribute('aria-pressed')).toBe('false');
  });

  it('switching to Code while fullscreen leaves fullscreen first', async () => {
    const { exit } = stubFullscreenApi();
    open('b.md', '# B');
    await screen.findByTestId('fs-md-view');
    await act(async () => { fireEvent.click(screen.getByTestId('fs-fullscreen')); });
    await act(async () => { fireEvent.click(screen.getByTestId('fs-mode-code')); });
    expect(exit).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('monaco')).toBeTruthy();
    expect(screen.queryByTestId('fs-fullscreen')).toBeNull();
  });

  it('without the Fullscreen API it falls back to a full-window overlay that Esc closes', async () => {
    open('c.md', '# C');
    await screen.findByTestId('fs-md-view');
    const btn = screen.getByTestId('fs-fullscreen');
    await act(async () => { fireEvent.click(btn); });
    const box = btn.closest('.fs-render');
    expect(box?.classList.contains('is-overlay')).toBe(true);
    await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }); });
    expect(box?.classList.contains('is-overlay')).toBe(false);
  });

  it('overlay Esc leaves other Esc handlers alone: an already-handled Esc does not close it', async () => {
    open('d.md', '# D');
    await screen.findByTestId('fs-md-view');
    const btn = screen.getByTestId('fs-fullscreen');
    await act(async () => { fireEvent.click(btn); });
    const box = btn.closest('.fs-render') as HTMLElement;
    expect(document.activeElement).toBe(box); // focused, so Esc reaches it before any click into an iframe
    const seen = vi.fn();
    window.addEventListener('keydown', seen);
    const dlg = document.createElement('div');
    document.body.appendChild(dlg);
    dlg.addEventListener('keydown', (e) => e.preventDefault()); // e.g. a dialog closing itself on Esc
    await act(async () => { fireEvent.keyDown(dlg, { key: 'Escape' }); });
    expect(box.classList.contains('is-overlay')).toBe(true);
    expect(seen).toHaveBeenCalledTimes(1); // not swallowed
    await act(async () => { fireEvent.keyDown(box, { key: 'Escape' }); });
    expect(box.classList.contains('is-overlay')).toBe(false);
    window.removeEventListener('keydown', seen);
    dlg.remove();
  });

  it('leaving the rendered view (tab switch to a code file) exits browser fullscreen', async () => {
    const { exit } = stubFullscreenApi();
    root = `/f${++n}`;
    filesStore.set(() => ({ byRoot: { [root]: { expanded: [], tabs: [{ path: 'e.md', preview: false }, { path: 'e.ts', preview: false }], active: 'e.md' } }, rootFor: {} }));
    fsRead.mockImplementation(async (_r: string, p: string) => ({ content: p === 'e.md' ? '# E' : 'x', size: 3, truncated: false, binary: false }));
    render(<FileViewer root={root} />);
    await screen.findByTestId('fs-md-view');
    await act(async () => { fireEvent.click(screen.getByTestId('fs-fullscreen')); });
    await act(async () => { fireEvent.click(screen.getByText('e.ts')); });
    await screen.findByTestId('monaco');
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('a refused fullscreen request falls back to the overlay', async () => {
    (Element.prototype as { requestFullscreen?: unknown }).requestFullscreen = vi.fn(() => Promise.reject(new Error('denied')));
    open('f.md', '# F');
    await screen.findByTestId('fs-md-view');
    const btn = screen.getByTestId('fs-fullscreen');
    await act(async () => { fireEvent.click(btn); });
    expect(btn.closest('.fs-render')?.classList.contains('is-overlay')).toBe(true);
  });

  it('the truncation notice stays visible inside the rendered (fullscreen) box', async () => {
    root = `/f${++n}`;
    filesStore.set(() => ({ byRoot: { [root]: { expanded: [], tabs: [{ path: 'big.md', preview: false }], active: 'big.md' } }, rootFor: {} }));
    fsRead.mockResolvedValue({ content: '# Big', size: 14_680_064, truncated: true, binary: false });
    render(<FileViewer root={root} />);
    await screen.findByTestId('fs-md-view');
    const trunc = screen.getByText(/Showing the first 1 MB/);
    expect(trunc.closest('.fs-render')).toBeTruthy();
  });

  it('no fullscreen button in code mode or for other files', async () => {
    open('x.ts', 'const x = 1');
    await screen.findByTestId('monaco');
    expect(screen.queryByTestId('fs-fullscreen')).toBeNull();
  });
});
