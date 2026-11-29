import { useSyncExternalStore } from 'react';

export type Mode = 'chat' | 'files';
export interface NavState { mode: Mode }

export const NAV_KEY = 'af.nav.v1';

function storage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

export function loadNav(): NavState {
  try {
    const raw = storage()?.getItem(NAV_KEY);
    return { mode: raw && (JSON.parse(raw) as { mode?: unknown }).mode === 'files' ? 'files' : 'chat' };
  } catch {
    return { mode: 'chat' };
  }
}

export function saveNav(n: NavState): void {
  try { storage()?.setItem(NAV_KEY, JSON.stringify({ mode: n.mode })); } catch { /* blocked or full: keep in memory */ }
}

let current: NavState = loadNav();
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
