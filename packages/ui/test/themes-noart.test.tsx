// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { applyTheme } from '../src/themes/index.ts';
import { ThemeBadge, ThemeDecor } from '../src/themes/Decor.tsx';

// The VITE_AF_ART=0 build: no artwork files at all.
vi.mock('../src/themes/art-files.ts', () => ({ artFiles: {} }));
vi.mock('../src/themes/art-files.local.ts', () => ({ artFiles: {} }));

afterEach(cleanup);

describe('build without artwork', () => {
  it('art skins still render their decor, with no images', async () => {
    const { container } = render(<><ThemeDecor /><ThemeBadge /></>);
    for (const id of ['jinx', 'yone', 'strange', 'spidey']) {
      await act(() => applyTheme(id));
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByTestId('theme-decor')).toBeInTheDocument();
      expect(container.querySelectorAll('img')).toHaveLength(0);
    }
  });
});
