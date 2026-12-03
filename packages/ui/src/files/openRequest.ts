import { useSyncExternalStore } from 'react';

/** "Show this file": a path a Chat tool card points at, for the files panel of that session to open.
 *  `path` is what the agent used: absolute, or relative to the session's working folder. */
export interface OpenFileRequest { sessionId: string; path: string; n: number }

let pending: OpenFileRequest | null = null;
let n = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export function requestOpenFile(sessionId: string, path: string): void {
  pending = { sessionId, path, n: ++n };
  emit();
}
/** Drop the request once handled (only if it is still the same one). */
export function clearOpenFile(req: OpenFileRequest): void {
  if (pending !== req) return;
  pending = null;
  emit();
}
export const openFileRequest = (): OpenFileRequest | null => pending;
export function onOpenFileRequest(f: () => void): () => void { subs.add(f); return () => { subs.delete(f); }; }
export function useOpenFileRequest(): OpenFileRequest | null {
  return useSyncExternalStore(onOpenFileRequest, () => pending);
}

/** The file a tool call reads or writes, if any (Read / Edit / Write / MultiEdit / NotebookEdit, Codex patches,
 *  OpenCode's camelCase `filePath`). Search tools' `path` is a folder, so it is not taken. */
export function toolFilePath(input: Record<string, unknown>): string | null {
  for (const k of ['file_path', 'notebook_path', 'filePath']) {
    const v = input[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

/** Absolute, normalized `/` path: `p` as is when absolute, else joined onto `cwd`. */
export function absPath(p: string, cwd: string): string {
  const raw = p.startsWith('/') ? p : `${cwd.replace(/\/+$/, '')}/${p}`;
  const out: string[] = [];
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop(); else out.push(part);
  }
  return `/${out.join('/')}`;
}

/** The root that holds `abs`: the current one first, else the deepest of `roots`; null = none of them. */
export function rootHolding(abs: string, current: string | undefined, roots: string[]): string | null {
  const inside = (r: string) => abs === r || abs.startsWith(`${r.replace(/\/+$/, '')}/`);
  if (current && inside(current)) return current;
  return roots.filter(inside).sort((a, b) => b.length - a.length)[0] ?? null;
}
