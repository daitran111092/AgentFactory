// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { absPath, clearOpenFile, openFileRequest, requestOpenFile, rootHolding, toolFilePath } from '../src/files/openRequest.ts';
import { OpenFileContext, ToolCard } from '../src/components/ToolCard.tsx';

afterEach(cleanup);

describe('openRequest helpers', () => {
  it('toolFilePath takes file_path / notebook_path / filePath, never a search folder', () => {
    expect(toolFilePath({ file_path: '/p/a.ts', old_string: 'x' })).toBe('/p/a.ts');
    expect(toolFilePath({ notebook_path: 'n.ipynb' })).toBe('n.ipynb');
    expect(toolFilePath({ filePath: 'src/b.ts' })).toBe('src/b.ts');
    expect(toolFilePath({ pattern: 'x', path: '/p/src' })).toBeNull();
    expect(toolFilePath({ command: 'ls' })).toBeNull();
    expect(toolFilePath({ file_path: '  ' })).toBeNull();
  });

  it('absPath keeps absolute paths, joins relative ones onto cwd, and folds . / ..', () => {
    expect(absPath('/p/a.ts', '/x')).toBe('/p/a.ts');
    expect(absPath('src/a.ts', '/p/')).toBe('/p/src/a.ts');
    expect(absPath('./src/../lib//b.ts', '/p')).toBe('/p/lib/b.ts');
  });

  it('rootHolding prefers the current root, else the deepest root holding the path', () => {
    expect(rootHolding('/p/app/a.ts', '/p', ['/p', '/p/app'])).toBe('/p');
    expect(rootHolding('/p/app/a.ts', '/w', ['/p', '/p/app', '/w'])).toBe('/p/app');
    expect(rootHolding('/pp/a.ts', undefined, ['/p'])).toBeNull();
    expect(rootHolding('/etc/x', '/p', ['/p'])).toBeNull();
  });

  it('a request stays pending until cleared, and only the same one clears it', () => {
    requestOpenFile('s1', 'a.ts');
    const first = openFileRequest()!;
    requestOpenFile('s1', 'b.ts');
    clearOpenFile(first);
    expect(openFileRequest()?.path).toBe('b.ts');
    clearOpenFile(openFileRequest()!);
    expect(openFileRequest()).toBeNull();
  });
});

describe('ToolCard · show file', () => {
  const tool = (input: Record<string, unknown>, name = 'Edit') =>
    ({ kind: 'tool', seq: 1, id: 't1', name, input, result: { ok: true, summary: '' } }) as never;

  it('a file tool gets a button that hands its path to the panel', () => {
    const open = vi.fn();
    render(<OpenFileContext.Provider value={open}><ToolCard item={tool({ file_path: '/p/src/a.ts' })} /></OpenFileContext.Provider>);
    const btn = screen.getByTestId('tool-open-file');
    expect(btn).toHaveAccessibleName('Show a.ts in the files panel');
    fireEvent.click(btn);
    expect(open).toHaveBeenCalledWith('/p/src/a.ts');
    // The card still expands from its head.
    expect(screen.getByRole('button', { name: /Edit/ })).toHaveAttribute('aria-expanded', 'false');
  });

  it('no button for tools without a file, nor outside a chat (History)', () => {
    render(<OpenFileContext.Provider value={vi.fn()}><ToolCard item={tool({ command: 'ls' }, 'Bash')} /></OpenFileContext.Provider>);
    expect(screen.queryByTestId('tool-open-file')).toBeNull();
    cleanup();
    render(<ToolCard item={tool({ file_path: '/p/a.ts' })} />);
    expect(screen.queryByTestId('tool-open-file')).toBeNull();
  });
});
