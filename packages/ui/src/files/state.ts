import { useSyncExternalStore } from 'react';
import { t } from '@af/shared';

export interface Tab { path: string; preview: boolean }
export interface RootView { expanded: string[]; tabs: Tab[]; active: string | null }
/**
 * Edit buffer of one open file. Exists only once the user edited it; a clean buffer (just saved) gives way to the next read.
 * baseMtimeMs = disk mtime the edits are based on (sent with the write); diskMtimeMs = newer mtime seen on disk ⇒ conflict.
 */
export interface EditBuffer { content: string; baseMtimeMs: number | null; dirty: boolean; diskMtimeMs?: number; saving?: boolean; error?: string }
/** rootFor: key = sessionId | 'none'. Paths are root-relative, '/'-separated, '' = root. buffers: key = bufKey(root, path). */
export interface FilesState { byRoot: Record<string, RootView>; rootFor: Record<string, string>; buffers?: Record<string, EditBuffer> }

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

export const bufKey = (root: string, path: string) => `${root}\u0000${path}`;
export const getBuffer = (root: string, path: string): EditBuffer | undefined => state.buffers?.[bufKey(root, path)];

export function setBuffer(root: string, path: string, b: EditBuffer | undefined): void {
  const k = bufKey(root, path);
  filesStore.set((s) => {
    if (s.buffers?.[k] === b) return s;
    const buffers = { ...s.buffers };
    if (b) buffers[k] = b; else delete buffers[k];
    return { ...s, buffers };
  });
}

export const dropBuffer = (root: string, path: string) => setBuffer(root, path, undefined);

/** A keystroke: `disk` is the last read of the file (its text and mtime). Editing a preview tab pins it so it is never replaced. */
export function editBuffer(root: string, path: string, content: string, disk: { content: string; mtimeMs: number }): void {
  const b = getBuffer(root, path);
  if (!b && content === disk.content) return;
  setBuffer(root, path, b ? { ...b, content, dirty: true, error: undefined } : { content, baseMtimeMs: disk.mtimeMs, dirty: true });
  updateView(root, (v) => pinTab(v, path));
}

/**
 * A read landed: a clean buffer gives way to disk; a dirty one remembers the disk mtime (≠ base ⇒ conflict).
 * A read older than the buffer's base started before our own save landed: ignored (false), the buffer is newer.
 */
export function syncRead(root: string, path: string, data: { mtimeMs: number }): boolean {
  const b = getBuffer(root, path);
  if (!b) return true;
  if (b.baseMtimeMs !== null && data.mtimeMs < b.baseMtimeMs) return false;
  if (!b.dirty) dropBuffer(root, path);
  else if (b.diskMtimeMs !== data.mtimeMs) setBuffer(root, path, { ...b, diskMtimeMs: data.mtimeMs });
  return true;
}

export const hasConflict = (b: EditBuffer | undefined): boolean =>
  !!b && b.dirty && !b.saving && b.diskMtimeMs !== undefined && b.diskMtimeMs !== b.baseMtimeMs;

/** "Giữ bản của tôi": keep the edits, rebase on the disk version so the next save overwrites it. */
export function keepMine(root: string, path: string): void {
  const b = getBuffer(root, path);
  if (!b || b.diskMtimeMs === undefined) return;
  setBuffer(root, path, { ...b, baseMtimeMs: b.diskMtimeMs, diskMtimeMs: undefined });
}

export const anyDirty = (): boolean => Object.values(state.buffers ?? {}).some((b) => b.dirty);

// Leaving the page asks while any file has unsaved edits — registered once here because buffers outlive the viewers.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => { if (anyDirty()) { e.preventDefault(); e.returnValue = ''; } });
}

export const DISCARD_PROMPT = (): string => t('files.discardPrompt');

/** Closes a tab; a dirty one only after the user agrees to drop the edits. */
export function requestCloseTab(root: string, path: string): void {
  if (getBuffer(root, path)?.dirty && !window.confirm(DISCARD_PROMPT())) return;
  dropBuffer(root, path);
  updateView(root, (v) => closeTab(v, path));
}
