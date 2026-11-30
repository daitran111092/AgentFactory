import { useSyncExternalStore } from 'react';

export interface ThemeDef {
  id: string;
  label: string;
  /** Google Fonts families only this theme needs, loaded when it is first chosen. */
  fonts?: string[];
  /** Editor colours; none = Monaco's stock dark theme. */
  editor?: { bg: string; fg: string; select: string; line: string };
}

export const THEMES: readonly ThemeDef[] = [
  { id: 'shapez', label: 'Shapez' },
  { id: 'hud', label: 'HUD', fonts: ['Orbitron'], editor: { bg: '#071a2a', fg: '#d6f4ff', select: '#17557f', line: '#6fa6c2' } },
  { id: 'jinx', label: 'Jinx 50/50', fonts: ['Permanent Marker', 'Rock Salt'], editor: { bg: '#0b0620', fg: '#f1e6ff', select: '#4a1b6e', line: '#9a86c4' } },
  { id: 'jinx-blue', label: 'Jinx 70% xanh', fonts: ['Permanent Marker', 'Rock Salt'], editor: { bg: '#080a22', fg: '#f1e6ff', select: '#1d3a7a', line: '#9a86c4' } },
  { id: 'yone', label: 'Yone', fonts: ['Zen Antique', 'Shippori Mincho B1'], editor: { bg: '#07101a', fg: '#e4eef0', select: '#5a1824', line: '#86a2ad' } },
  { id: 'strange', label: 'Doctor Strange', fonts: ['Cinzel'], editor: { bg: '#0d1520', fg: '#f3ece2', select: '#5a3a10', line: '#a39a8c' } },
  { id: 'spidey', label: 'Spider-Man', fonts: ['Bebas Neue'], editor: { bg: '#0c1122', fg: '#f2f4f8', select: '#6a1016', line: '#9aa6bd' } },
  { id: 'xmas', label: 'Christmas', fonts: ['Mountains of Christmas'], editor: { bg: '#0a1620', fg: '#f4efe6', select: '#5a1a22', line: '#8fa7b8' } },
];

export const DEFAULT_THEME = 'shapez';
export const THEME_KEY = 'af.theme';

const known = (id: unknown): id is string => THEMES.some((t) => t.id === id);

export function loadTheme(): string {
  try {
    const id = localStorage.getItem(THEME_KEY);
    return known(id) ? id : DEFAULT_THEME;
  } catch { return DEFAULT_THEME; }
}

function loadFonts(t: ThemeDef): void {
  for (const family of t.fonts ?? []) {
    const id = `af-font-${family.replace(/\s+/g, '-')}`;
    if (document.getElementById(id)) continue;
    const link = document.createElement('link');
    link.id = id;
    link.rel = 'stylesheet';
    link.href = `https://fonts.googleapis.com/css2?family=${family.replace(/\s+/g, '+')}:wght@400;700&display=swap`;
    document.head.append(link);
  }
}

let current = DEFAULT_THEME;
const subs = new Set<() => void>();

/** Sets `data-theme` on <html>; call before the first render so a saved theme never flashes Shapez. */
export function applyTheme(id: string, persist = false): void {
  const def = THEMES.find((t) => t.id === id) ?? THEMES[0]!;
  current = def.id;
  document.documentElement.dataset.theme = def.id;
  loadFonts(def);
  if (persist) { try { localStorage.setItem(THEME_KEY, def.id); } catch { /* blocked or full: this run only */ } }
  subs.forEach((f) => f());
}

export const currentTheme = (): string => current;
export const subscribeTheme = (f: () => void): (() => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useTheme = (): string => useSyncExternalStore(subscribeTheme, currentTheme);
