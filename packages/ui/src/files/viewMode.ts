import { useSyncExternalStore } from 'react';

export type ViewKind = 'markdown' | 'html' | null;
export type ViewMode = 'view' | 'code';

export function viewKindOf(path: string): ViewKind {
  const m = /\.([^./]+)$/.exec(path);
  const ext = m ? m[1].toLowerCase() : '';
  if (ext === 'md' || ext === 'markdown') return 'markdown';
  if (ext === 'html' || ext === 'htm') return 'html';
  return null;
}

// Remembered for the session only (no persistence), keyed by root + path.
const modes = new Map<string, ViewMode>();
const subs = new Set<() => void>();
const keyOf = (root: string, path: string) => `${root}\u0000${path}`;

export function useViewMode(root: string, path: string): [ViewMode, (m: ViewMode) => void] {
  const key = keyOf(root, path);
  const mode = useSyncExternalStore(
    (f) => { subs.add(f); return () => { subs.delete(f); }; },
    () => modes.get(key) ?? 'view',
  );
  const set = (m: ViewMode) => { modes.set(key, m); subs.forEach((f) => f()); };
  return [mode, set];
}

/** Resolves a relative link against the directory of `fromPath` (root-relative, '/'). null = not an in-root file link. */
export function resolveRel(fromPath: string, href: string): string | null {
  if (!href || href.startsWith('#') || href.startsWith('/') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) return null;
  const target = href.replace(/[#?].*$/, '');
  if (!target) return null;
  let rel: string;
  try { rel = decodeURIComponent(target); } catch { rel = target; }
  const out = fromPath.split('/').slice(0, -1);
  for (const seg of rel.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { if (!out.length) return null; out.pop(); } else out.push(seg);
  }
  return out.length ? out.join('/') : null;
}
