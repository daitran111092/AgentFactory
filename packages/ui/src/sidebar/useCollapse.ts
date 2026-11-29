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

/** Never-touched node: projects start open (the list is flat), "Cũ hơn" closed. */
export const defaultOpen = (key: string): boolean => !key.startsWith('older:');

export interface Collapse {
  isOpen(key: string): boolean;
  toggle(key: string): void;
  openAll(keys: string[]): void;
}

export function useCollapse(): Collapse {
  const [map, setMap] = useState<OpenMap>(loadOpen);
  const isOpen = useCallback((key: string) => map[key] ?? defaultOpen(key), [map]);
  const update = useCallback((fn: (m: OpenMap) => OpenMap) => setMap((m) => { const n = fn(m); if (n !== m) saveOpen(n); return n; }), []);
  const toggle = useCallback((key: string) => update((m) => ({ ...m, [key]: !(m[key] ?? defaultOpen(key)) })), [update]);
  const openAll = useCallback((keys: string[]) => update((m) => (keys.every((k) => m[k] === true) ? m : { ...m, ...Object.fromEntries(keys.map((k) => [k, true])) })), [update]);
  return { isOpen, toggle, openAll };
}

export function ancestorsOf(tree: ProjectItem[], sessionId: string): string[] | null {
  const has = (list: { id: string }[]) => list.some((s) => s.id === sessionId);
  for (const p of tree) {
    if (has(p.sessions.direct)) return [p.key];
    if (has(p.sessions.older)) return [p.key, `older:${p.project.id}`];
  }
  return null;
}
