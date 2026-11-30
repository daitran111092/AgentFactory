import { useSyncExternalStore } from 'react';

export type Mode = 'chat' | 'files' | 'history';
const MODES: readonly unknown[] = ['chat', 'files', 'history'] satisfies Mode[];
/** mode null = the user never picked one (⇒ Chat). An unknown saved mode (e.g. the old 'map') also falls back to Chat. */
export interface NavState { mode: Mode | null }

export const NAV_KEY = 'af.nav.v1';

function storage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

export function loadNav(): NavState {
  try {
    const raw = storage()?.getItem(NAV_KEY);
    if (!raw) return { mode: null };
    const o = JSON.parse(raw) as { mode?: unknown };
    return { mode: MODES.includes(o.mode) ? (o.mode as Mode) : null };
  } catch {
    return { mode: null };
  }
}

export function saveNav(n: NavState): void {
  try { storage()?.setItem(NAV_KEY, JSON.stringify({ mode: n.mode })); } catch { /* blocked or full: keep in memory */ }
}

export const initialNav = (): NavState => loadNav();

export function resolveMode(n: NavState): Mode {
  return n.mode === 'files' || n.mode === 'history' ? n.mode : 'chat';
}

let current: NavState = initialNav();
const subs = new Set<() => void>();

export const nav = {
  get: (): NavState => current,
  set(fn: (n: NavState) => NavState): void {
    const next = fn(current);
    if (next === current) return;
    current = next;
    saveNav(current);
    subs.forEach((f) => f());
  },
  /** Replace without persisting (boot, tests). */
  replace(n: NavState): void { current = n; subs.forEach((f) => f()); },
  subscribe(f: () => void): () => void { subs.add(f); return () => { subs.delete(f); }; },
};

/** Selector must return a reference stored in the nav state. */
export function useNav<T>(sel: (n: NavState) => T): T {
  return useSyncExternalStore(nav.subscribe, () => sel(nav.get()));
}
