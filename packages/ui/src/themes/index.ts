import { useSyncExternalStore } from 'react';
import { reloadForStaleChunk } from '../stale-chunk.ts';
import type { Skin } from './skin.ts';

export interface ThemeDef {
  id: string;
  label: string;
  /** Google Fonts families only this theme needs, loaded when it is first chosen. */
  fonts?: string[];
  /** Editor colours; none = Monaco's stock dark theme. */
  editor?: { bg: string; fg: string; select: string; line: string };
  /** The skin's own module (components + CSS), fetched the first time it is chosen; none = the base look only. */
  load?: () => Promise<{ default: Skin }>;
}

/* Each `import()` is its own chunk: a session pays only for the skins it actually shows. */
export const THEMES: readonly ThemeDef[] = [
  { id: 'shapez', label: 'Shapez' },
  { id: 'hud', label: 'HUD', fonts: ['Orbitron'], editor: { bg: '#071a2a', fg: '#d6f4ff', select: '#17557f', line: '#6fa6c2' }, load: () => import('./skins/hud/hud.ts') },
  { id: 'jinx', label: 'Jinx 50/50', fonts: ['Permanent Marker', 'Rock Salt'], editor: { bg: '#0b0620', fg: '#f1e6ff', select: '#4a1b6e', line: '#9a86c4' }, load: () => import('./skins/jinx/jinx.tsx') },
  { id: 'jinx-blue', label: 'Jinx 70% xanh', fonts: ['Permanent Marker', 'Rock Salt'], editor: { bg: '#080a22', fg: '#f1e6ff', select: '#1d3a7a', line: '#9a86c4' }, load: () => import('./skins/jinx/jinx.tsx') },
  { id: 'yone', label: 'Yone', fonts: ['Zen Antique', 'Shippori Mincho B1'], editor: { bg: '#07101a', fg: '#e4eef0', select: '#5a1824', line: '#86a2ad' }, load: () => import('./skins/yone/yone.tsx') },
  { id: 'strange', label: 'Doctor Strange', fonts: ['Cinzel'], editor: { bg: '#0d1520', fg: '#f3ece2', select: '#5a3a10', line: '#a39a8c' }, load: () => import('./skins/strange/strange.tsx') },
  { id: 'spidey', label: 'Spider-Man', fonts: ['Bebas Neue'], editor: { bg: '#0c1122', fg: '#f2f4f8', select: '#6a1016', line: '#9aa6bd' }, load: () => import('./skins/spidey/spidey.tsx') },
  { id: 'xmas', label: 'Christmas', fonts: ['Mountains of Christmas'], editor: { bg: '#0a1620', fg: '#f4efe6', select: '#5a1a22', line: '#8fa7b8' }, load: () => import('./skins/xmas/xmas.tsx') },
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
/** Skin modules already fetched, by theme id. A theme is never shown before its module is here. */
const skins = new Map<string, Skin>();
/** Bumped by every applyTheme: a slow load that lost the race to a later pick is dropped. */
let pick = 0;

function show(id: string): void {
  current = id;
  document.documentElement.dataset.theme = id;
  subs.forEach((f) => f());
}

/**
 * Switches to a theme: sets `data-theme` on <html> once the skin's module (its CSS and components) is loaded, so a
 * skin never shows half-styled. Synchronous when nothing needs fetching (Shapez, or a skin seen before this run).
 * Call before the first render and wait for it, so a saved skin never flashes Shapez.
 */
export function applyTheme(id: string, persist = false): Promise<void> {
  const def = THEMES.find((t) => t.id === id) ?? THEMES[0]!;
  const mine = ++pick;
  loadFonts(def);
  if (persist) { try { localStorage.setItem(THEME_KEY, def.id); } catch { /* blocked or full: this run only */ } }
  if (!def.load || skins.has(def.id)) { show(def.id); return Promise.resolve(); }
  return def.load().then(
    (m) => { skins.set(def.id, m.default); },
    (e: unknown) => {
      if (reloadForStaleChunk(e)) return new Promise<never>(() => {});
      console.warn(`skin ${def.id} failed to load`, e);
      skins.set(def.id, {}); // the base look still applies; better than staying on the old skin
    },
  ).then(() => { if (mine === pick) show(def.id); });
}

/** The loaded module of a theme, if it has one. */
export const loadedSkin = (id: string): Skin | undefined => skins.get(id);
export const currentTheme = (): string => current;
export const subscribeTheme = (f: () => void): (() => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useTheme = (): string => useSyncExternalStore(subscribeTheme, currentTheme);
