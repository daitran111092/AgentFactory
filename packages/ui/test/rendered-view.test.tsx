// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
import { resolveRel, viewKindOf } from '../src/files/viewMode.ts';

const fsRead = Api.fsRead as unknown as ReturnType<typeof vi.fn>;
const ok = (content: string) => ({ content, size: content.length, truncated: false, binary: false });
let n = 0;
let root = '/r0';
function seed(tabs: { path: string; preview: boolean }[], active: string | null) {
  root = `/r${++n}`; // fresh root per test: view modes are remembered per root + path
  filesStore.set(() => ({ byRoot: { [root]: { expanded: [], tabs, active } }, rootFor: {} }));
}
const byPath = (files: Record<string, string>) =>
  fsRead.mockImplementation(async (_r: string, p: string) => ok(files[p] ?? ''));

const blobs: Blob[] = [];
const revoked: string[] = [];
beforeEach(() => {
  fsRead.mockReset();
  blobs.length = 0; revoked.length = 0;
  URL.createObjectURL = ((b: Blob) => { blobs.push(b); return `blob:test/${blobs.length}`; }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = ((u: string) => { revoked.push(u); }) as typeof URL.revokeObjectURL;
});
afterEach(cleanup);

describe('rendered view', () => {
  it('renders markdown with a table; toggle to code is remembered per file', async () => {
    seed([{ path: 'README.md', preview: false }, { path: 'a.ts', preview: false }], 'README.md');
    byPath({ 'README.md': '# Tiêu đề\n\n| a | b |\n|---|---|\n| 1 | 2 |', 'a.ts': 'x' });
    render(<FileViewer root={root} />);
    const md = await screen.findByTestId('fs-md-view');
    expect(md.querySelector('h1')?.textContent).toBe('Tiêu đề');
    expect(md.querySelector('table')).toBeTruthy();
    expect(screen.queryByTestId('monaco')).toBeNull();
    fireEvent.click(screen.getByTestId('fs-mode-code'));
    expect(await screen.findByTestId('monaco')).toBeTruthy();
    expect(screen.queryByTestId('fs-md-view')).toBeNull();
    fireEvent.click(screen.getByText('a.ts'));
    await waitFor(() => expect(screen.getByTestId('monaco').textContent).toBe('x'));
    expect(screen.queryByTestId('fs-mode-code')).toBeNull();
    fireEvent.click(screen.getByText('README.md'));
    await waitFor(() => expect(screen.getByTestId('monaco').textContent).toContain('Tiêu đề'));
    expect(screen.queryByTestId('fs-md-view')).toBeNull();
  });

  it('html goes into a sandboxed iframe', async () => {
    seed([{ path: 'page.html', preview: false }], 'page.html');
    byPath({ 'page.html': '<h1>x</h1><script>1</script>' });
    render(<FileViewer root={root} />);
    const f = await screen.findByTestId('fs-html-view');
    expect(f.tagName).toBe('IFRAME');
    expect(f.getAttribute('sandbox')).toBe('allow-scripts');
    expect(f.getAttribute('src')).toMatch(/^blob:/);
    expect(f.hasAttribute('srcdoc')).toBe(false);
    expect(await blobs[0].text()).toContain('<h1>x</h1><script>1</script>');
    expect(await blobs[0].text()).toContain("a[href^=\"#\"]");
    expect(screen.queryByTestId('monaco')).toBeNull();
  });

  it('does not render raw html in markdown', async () => {
    seed([{ path: 'x.md', preview: false }], 'x.md');
    byPath({ 'x.md': '<script>alert(1)</script>\n\nhi' });
    render(<FileViewer root={root} />);
    const md = await screen.findByTestId('fs-md-view');
    expect(md.querySelector('script')).toBeNull();
  });

  it('links: relative opens a tab, escaping does nothing, external opens new tab', async () => {
    seed([{ path: 'docs/a/README.md', preview: false }], 'docs/a/README.md');
    byPath({ 'docs/a/README.md': '[g](../guide.md#x) [x](../../../etc/p.md) [w](https://example.com)', 'docs/guide.md': 'g' });
    render(<FileViewer root={root} />);
    await screen.findByTestId('fs-md-view');
    fireEvent.click(screen.getByText('x'));
    expect(filesStore.get().byRoot[root].tabs).toHaveLength(1);
    const w = screen.getByText('w');
    expect(w.getAttribute('target')).toBe('_blank');
    expect(w.getAttribute('rel')).toContain('noopener');
    fireEvent.click(screen.getByText('g'));
    const v = filesStore.get().byRoot[root];
    expect(v.active).toBe('docs/guide.md');
    expect(v.tabs.find((t) => t.path === 'docs/guide.md')?.preview).toBe(false);
  });

  it('upper-case extension is viewable; .ts is not', async () => {
    seed([{ path: 'NOTES.MD', preview: false }], 'NOTES.MD');
    byPath({ 'NOTES.MD': '# n' });
    render(<FileViewer root={root} />);
    expect(await screen.findByTestId('fs-md-view')).toBeTruthy();
    cleanup();
    seed([{ path: 'a.ts', preview: false }], 'a.ts');
    byPath({ 'a.ts': 'x' });
    render(<FileViewer root={root} />);
    expect(await screen.findByTestId('monaco')).toBeTruthy();
    expect(screen.queryByTestId('fs-mode-view')).toBeNull();
  });

  it('html blob url is revoked on content change and unmount', async () => {
    const { HtmlView } = await import('../src/files/HtmlView.tsx');
    const r = render(<HtmlView path="a.html" content="<p>1</p>" />);
    await waitFor(() => expect(screen.getByTestId('fs-html-view').getAttribute('src')).toBe('blob:test/1'));
    r.rerender(<HtmlView path="a.html" content="<p>2</p>" />);
    await waitFor(() => expect(screen.getByTestId('fs-html-view').getAttribute('src')).toBe('blob:test/2'));
    expect(revoked).toEqual(['blob:test/1']);
    r.unmount();
    expect(revoked).toEqual(['blob:test/1', 'blob:test/2']);
  });

  it('heading ids follow GitHub slugs, duplicates get suffixes', async () => {
    seed([{ path: 'h.md', preview: false }], 'h.md');
    byPath({ 'h.md': '## my_func\n\n## Same  Name\n\n## Same  Name\n\n## Same  Name' });
    render(<FileViewer root={root} />);
    const md = await screen.findByTestId('fs-md-view');
    await waitFor(() => expect([...md.querySelectorAll('h2')].map((h) => h.id)).toEqual(['my_func', 'same--name', 'same--name-1', 'same--name-2']));
  });

  it('link to current file with hash scrolls to the heading', async () => {
    seed([{ path: 'README.md', preview: false }], 'README.md');
    byPath({ 'README.md': '[x](README.md#sec)\n\n## Sec' });
    const spy = vi.fn();
    Element.prototype.scrollIntoView = spy;
    render(<FileViewer root={root} />);
    await screen.findByTestId('fs-md-view');
    fireEvent.click(screen.getByText('x'));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(filesStore.get().byRoot[root].tabs).toHaveLength(1);
  });

  it('viewKindOf / resolveRel', () => {
    expect(viewKindOf('a/B.markdown')).toBe('markdown');
    expect(viewKindOf('x.HTM')).toBe('html');
    expect(viewKindOf('x.ts')).toBeNull();
    expect(resolveRel('docs/a/README.md', '../guide.md#x')).toBe('docs/guide.md');
    expect(resolveRel('a.md', '../x.md')).toBeNull();
    expect(resolveRel('a.md', 'https://x')).toBeNull();
    expect(resolveRel('a.md', 'mailto:a@b')).toBeNull();
    expect(resolveRel('a.md', '#h')).toBeNull();
    expect(resolveRel('d/a.md', './b.md?x=1')).toBe('d/b.md');
  });
});
