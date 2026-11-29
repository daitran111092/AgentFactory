// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FileIcon, fileIconName, folderIconName } from '../src/files/fileIcons.tsx';
import { ICON_BODIES } from '../src/files/fileIcons.data.ts';
import map from '../src/files/fileIcons.map.json';

describe('fileIconName', () => {
  it('matches exact filenames case-insensitively', () => {
    expect(fileIconName('package.json')).toBe('package-json');
    expect(fileIconName('Dockerfile')).toBe('docker');
    expect(fileIconName('README.md')).toBe('readme');
    expect(fileIconName('.env.local')).toBe('env');
    expect(fileIconName('vite.config.ts')).toBe('vite');
  });
  it('prefers the longest dotted suffix', () => {
    expect(fileIconName('FileTree.test.tsx')).toBe('typescript-test');
    expect(fileIconName('global.d.ts')).toBe('typescript-def');
    expect(fileIconName('App.tsx')).toBe('typescript-react');
    expect(fileIconName('a.b.c.ts')).toBe('typescript');
  });
  it('falls back to the generic file icon', () => {
    expect(fileIconName('NOTES')).toBe('file');
    expect(fileIconName('x.unknownext')).toBe('file');
    expect(fileIconName('.hidden')).toBe('file');
  });
});

describe('folderIconName', () => {
  it('uses named folder icons with open variants', () => {
    expect(folderIconName('src', false)).toBe('folder-src');
    expect(folderIconName('src', true)).toBe('folder-src-open');
    expect(folderIconName('Tests', false)).toBe('folder-tests');
    expect(folderIconName('whatever', true)).toBe('folder-open');
  });
});

describe('icon data', () => {
  it('has a body for every mapped icon', () => {
    const folders = Object.values(map.folders).flatMap((f) => [f, `${f}-open`]);
    for (const icon of [...Object.values(map.files), ...Object.values(map.exts), ...folders]) expect(ICON_BODIES[icon], icon).toBeTruthy();
  });
  it('renders an inline svg', () => {
    const { container } = render(<FileIcon icon="typescript" />);
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('data-icon')).toBe('typescript');
    expect(svg.innerHTML).toContain('<path');
  });
});
