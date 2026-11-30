// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DEFAULT_THEME, THEMES, THEME_KEY, applyTheme, currentTheme, loadTheme, loadedSkin } from '../src/themes/index.ts';
import { ThemeBadge, ThemeDecor } from '../src/themes/Decor.tsx';
import { graffiti } from '../src/themes/skins/jinx/jinx.tsx';
import { ThemePicker } from '../src/themes/ThemePicker.tsx';

const fontLinks = () => document.head.querySelectorAll('link[id^="af-font-"]');

beforeEach(() => { localStorage.clear(); fontLinks().forEach((l) => l.remove()); applyTheme(DEFAULT_THEME); });
afterEach(cleanup);

describe('theme runtime', () => {
  it('offers the 8 approved themes, Shapez first and default', () => {
    expect(THEMES.map((t) => t.id)).toEqual(['shapez', 'hud', 'jinx', 'jinx-blue', 'yone', 'strange', 'spidey', 'xmas']);
    expect(DEFAULT_THEME).toBe('shapez');
  });

  it('applyTheme sets data-theme and saves only when asked', async () => {
    await applyTheme('hud');
    expect(document.documentElement.dataset.theme).toBe('hud');
    expect(localStorage.getItem(THEME_KEY)).toBeNull();
    await applyTheme('yone', true);
    expect(localStorage.getItem(THEME_KEY)).toBe('yone');
    expect(loadTheme()).toBe('yone');
  });

  it('an unknown saved or requested theme falls back to Shapez', () => {
    localStorage.setItem(THEME_KEY, 'gone');
    expect(loadTheme()).toBe('shapez');
    applyTheme('gone');
    expect(currentTheme()).toBe('shapez');
  });

  it('loads a theme\'s fonts once, and none for Shapez', () => {
    expect(fontLinks()).toHaveLength(0);
    applyTheme('jinx');
    applyTheme('jinx-blue');
    expect([...fontLinks()].map((l) => l.id).sort()).toEqual(['af-font-Permanent-Marker', 'af-font-Rock-Salt']);
  });
});

describe('skin modules', () => {
  it('a skin\'s code and CSS load only when it is chosen, and stay for the next pick', async () => {
    expect(loadedSkin('xmas')).toBeUndefined();
    const first = applyTheme('xmas');
    expect(document.documentElement.dataset.theme).toBe('shapez'); // not shown half-styled while it loads
    await first;
    expect(document.documentElement.dataset.theme).toBe('xmas');
    expect(loadedSkin('xmas')?.Decor).toBeTypeOf('function');
    applyTheme('shapez');
    applyTheme('xmas');
    expect(document.documentElement.dataset.theme).toBe('xmas'); // seen before: switches at once
  });

  it('a slow skin that lost the race to a later pick is not shown', async () => {
    const slow = applyTheme('yone');
    await applyTheme('shapez');
    await slow;
    expect(document.documentElement.dataset.theme).toBe('shapez');
  });

  it('Shapez needs no module', () => {
    expect(THEMES.find((t) => t.id === 'shapez')?.load).toBeUndefined();
  });
});

describe('ThemePicker', () => {
  it('switches and remembers the theme', async () => {
    render(<ThemePicker />);
    fireEvent.change(screen.getByTestId('theme-select'), { target: { value: 'spidey' } });
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('spidey'));
    expect(localStorage.getItem(THEME_KEY)).toBe('spidey');
    expect(screen.getByTestId('theme-select')).toHaveValue('spidey');
  });
});

describe('decoration', () => {
  it('mounts nothing for themes without a layer', async () => {
    render(<ThemeDecor />);
    expect(screen.queryByTestId('theme-decor')).toBeNull();
    await act(() => applyTheme('hud'));
    expect(screen.queryByTestId('theme-decor')).toBeNull();
  });

  it('mounts only the chosen theme, and unmounts it on change', async () => {
    render(<ThemeDecor />);
    await act(() => applyTheme('jinx'));
    expect(screen.getByTestId('jinx-wall')).toBeInTheDocument();
    expect(screen.queryByTestId('strange-sparks')).toBeNull();
    await act(() => applyTheme('strange'));
    expect(screen.queryByTestId('jinx-wall')).toBeNull();
    expect(screen.getByTestId('strange-sparks')).toBeInTheDocument();
    await act(() => applyTheme('shapez'));
    expect(screen.queryByTestId('theme-decor')).toBeNull();
  });

  it('a default build has no artwork: images and crests stay out', async () => {
    const { container } = render(<><ThemeDecor /><ThemeBadge /></>);
    for (const id of ['jinx', 'yone', 'strange', 'spidey']) {
      await act(() => applyTheme(id));
      expect(container.querySelectorAll('img')).toHaveLength(0);
    }
  });

  it('Christmas draws its own snow, lights and tree: no artwork needed', async () => {
    const { container } = render(<><ThemeDecor /><ThemeBadge /></>);
    await act(() => applyTheme('xmas'));
    expect(screen.getByTestId('xmas-snow')).toBeInTheDocument();
    expect(container.querySelectorAll('.xm-bulb').length).toBeGreaterThan(10);
    expect(container.querySelector('.badge-xmas svg')).toBeInTheDocument();
    await act(() => applyTheme('shapez'));
    expect(screen.queryByTestId('xmas-snow')).toBeNull();
  });

  it('the graffiti wall is the same every time for a window size', () => {
    expect(graffiti(1280, 760)).toBe(graffiti(1280, 760));
    expect(graffiti(1280, 760).match(/<(?:text|g) /g)).toHaveLength(48);
  });
});
