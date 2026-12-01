// The heavy part of a draft (pasted images, collapsed paste blocks) in IndexedDB, so a reload keeps it.
// Text stays in localStorage (sync, first paint). Any storage failure just means memory only.
import type { DraftImage } from './draft.ts';

export interface DraftBlobs { images: DraftImage[]; pastes: Record<string, string> }

const DB = 'af-drafts';
const STORE = 'drafts';
let opening: Promise<IDBDatabase | null> | null = null;

function db(): Promise<IDBDatabase | null> {
  if (opening) return opening;
  opening = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') { resolve(null); return; }
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
  return opening;
}

function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return db().then((d) => new Promise<T | undefined>((resolve) => {
    if (!d) { resolve(undefined); return; }
    try {
      const req = fn(d.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(undefined);
    } catch { resolve(undefined); }
  }));
}

export async function loadBlobs(sessionId: string): Promise<DraftBlobs | null> {
  const v = await run<unknown>('readonly', (s) => s.get(sessionId));
  if (!v || typeof v !== 'object') return null;
  const o = v as Partial<DraftBlobs>;
  return { images: Array.isArray(o.images) ? o.images : [], pastes: o.pastes && typeof o.pastes === 'object' ? o.pastes : {} };
}

// Sessions whose record was already read on this page: from then on memory is the truth and only writes happen.
const loaded = new Set<string>();
export const blobsLoaded = (sessionId: string): boolean => loaded.has(sessionId);
export const markBlobsLoaded = (sessionId: string): void => { loaded.add(sessionId); };

const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; blobs: DraftBlobs }>();
export const SAVE_DEBOUNCE_MS = 300;

function write(sessionId: string, blobs: DraftBlobs): void {
  const empty = !blobs.images.length && !Object.keys(blobs.pastes).length;
  void (empty ? run('readwrite', (s) => s.delete(sessionId)) : run('readwrite', (s) => s.put(blobs, sessionId)));
}

/** Debounced write; an empty draft deletes the record. */
export function saveBlobs(sessionId: string, blobs: DraftBlobs): void {
  const prev = pending.get(sessionId);
  if (prev) clearTimeout(prev.timer);
  pending.set(sessionId, { blobs, timer: setTimeout(() => { pending.delete(sessionId); write(sessionId, blobs); }, SAVE_DEBOUNCE_MS) });
}

/** Writes every pending draft now (page going away: a paste just before a reload must not be lost). */
export function flushBlobs(): void {
  for (const [id, p] of pending) { clearTimeout(p.timer); write(id, p.blobs); }
  pending.clear();
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', flushBlobs);

/** Test helper. */
export function resetBlobsForTest(): void { loaded.clear(); for (const p of pending.values()) clearTimeout(p.timer); pending.clear(); }
