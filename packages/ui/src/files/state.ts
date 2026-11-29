import { useSyncExternalStore } from 'react';

export interface Tab { path: string; preview: boolean }
export interface RootView { expanded: string[]; tabs: Tab[]; active: string | null }
/** rootFor: key = sessionId | 'none'. Paths are root-relative, '/'-separated, '' = root. */
export interface FilesState { byRoot: Record<string, RootView>; rootFor: Record<string, string> }

export const emptyView: RootView = { expanded: [], tabs: [], active: null };

export function openTab(v: RootView, path: string, pin: boolean): RootView {
  const i = v.tabs.findIndex((t) => t.path === path);
  if (i >= 0) {
    const tabs = pin && v.tabs[i].preview ? v.tabs.map((t, j) => (j === i ? { ...t, preview: false } : t)) : v.tabs;
    return { ...v, tabs, active: path };
  }
  const tab: Tab = { path, preview: !pin };
  if (pin) return { ...v, tabs: [...v.tabs, tab], active: path };
  const p = v.tabs.findIndex((t) => t.preview);
  const tabs = p >= 0 ? v.tabs.map((t, j) => (j === p ? tab : t)) : [...v.tabs, tab];
  return { ...v, tabs, active: path };
}

export function pinTab(v: RootView, path: string): RootView {
  if (!v.tabs.some((t) => t.path === path && t.preview)) return v;
  return { ...v, tabs: v.tabs.map((t) => (t.path === path ? { ...t, preview: false } : t)) };
}

export function closeTab(v: RootView, path: string): RootView {
  const i = v.tabs.findIndex((t) => t.path === path);
  if (i < 0) return v;
  const tabs = v.tabs.filter((_, j) => j !== i);
  if (v.active !== path) return { ...v, tabs };
  return { ...v, tabs, active: (tabs[i] ?? tabs[i - 1])?.path ?? null };
}

export function setExpanded(v: RootView, dir: string, open: boolean): RootView {
  if (dir === '') return v;
  const has = v.expanded.includes(dir);
  if (open === has) return v;
  return { ...v, expanded: open ? [...v.expanded, dir] : v.expanded.filter((d) => d !== dir) };
}

/** Expands every parent directory of `path` (the root '' is always considered open). */
export function reveal(v: RootView, path: string): RootView {
  const parts = path.split('/').filter(Boolean);
  let out = v;
  for (let i = 1; i < parts.length; i++) out = setExpanded(out, parts.slice(0, i).join('/'), true);
  return out;
}

const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);

export function tabLabel(tabs: Tab[], path: string): { name: string; hint?: string } {
  const name = baseName(path);
  const dup = tabs.some((t) => t.path !== path && baseName(t.path) === name);
  if (!dup) return { name };
  const i = path.lastIndexOf('/');
  return { name, hint: i > 0 ? path.slice(0, i) : '/' };
}

let state: FilesState = { byRoot: {}, rootFor: {} };
const subs = new Set<() => void>();

export const filesStore = {
  get: () => state,
  set(fn: (s: FilesState) => FilesState) {
    const next = fn(state);
    if (next === state) return;
    state = next;
    subs.forEach((f) => f());
  },
  subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
};

/** Selector must return a reference stored in state (not a new array/object). */
export function useFiles<T>(sel: (s: FilesState) => T): T {
  return useSyncExternalStore(filesStore.subscribe, () => sel(filesStore.get()));
}

export function updateView(root: string, fn: (v: RootView) => RootView): void {
  filesStore.set((s) => {
    const cur = s.byRoot[root] ?? emptyView;
    const next = fn(cur);
    if (next === cur) return s;
    return { ...s, byRoot: { ...s.byRoot, [root]: next } };
  });
}
