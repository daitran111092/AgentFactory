import { useCallback, useState } from 'react';
import type { ProjectItem } from './tree.ts';

export const OPEN_STORE_KEY = 'af.sidebar.open';
export type OpenMap = Record<string, boolean>;

/** Persisted open/closed map; anything unreadable (no storage, broken JSON, wrong shape) → {}. */
export function loadOpen(): OpenMap {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(OPEN_STORE_KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as OpenMap) : {};
  } catch { return {}; }
}
function saveOpen(m: OpenMap): void {
  try { localStorage.setItem(OPEN_STORE_KEY, JSON.stringify(m)); } catch { /* storage full/denied: keep in memory only */ }
}

/** Never-touched node: open only when it needs attention (running / waiting on you). */
export function defaultOpen(_key: string, hot: boolean): boolean {
  return hot;
}

export interface Collapse {
  isOpen(key: string, hot?: boolean): boolean;
  toggle(key: string, hot?: boolean): void;
  openAll(keys: string[]): void;
}

export function useCollapse(): Collapse {
  const [map, setMap] = useState<OpenMap>(loadOpen);
  const isOpen = useCallback((key: string, hot = false) => map[key] ?? defaultOpen(key, hot), [map]);
  const update = useCallback((fn: (m: OpenMap) => OpenMap) => setMap((m) => { const n = fn(m); if (n !== m) saveOpen(n); return n; }), []);
  const toggle = useCallback((key: string, hot = false) => update((m) => ({ ...m, [key]: !(m[key] ?? defaultOpen(key, hot)) })), [update]);
  const openAll = useCallback((keys: string[]) => update((m) => (keys.every((k) => m[k] === true) ? m : { ...m, ...Object.fromEntries(keys.map((k) => [k, true])) })), [update]);
  return { isOpen, toggle, openAll };
}

export function ancestorsOf(tree: ProjectItem[], sessionId: string): string[] | null {
  const has = (list: { id: string }[]) => list.some((s) => s.id === sessionId);
  for (const top of tree) {
    if (has(top.sessions.direct)) return [top.key];
    for (const g of top.sessions.groups) if (has(g.sessions)) return [top.key, g.key];
    if (has(top.sessions.archived)) return [top.key, `archived:${top.project.id}`];
  }
  return null;
}
