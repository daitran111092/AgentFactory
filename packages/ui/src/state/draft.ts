// Lets any part of a chat hand text to that session's Composer (e.g. "reuse this old prompt").
type Listener = (text: string) => void;
const listeners = new Map<string, Set<Listener>>();

/** Adds `text` to the composer of `sessionId`, below any draft already typed there. */
export function fillComposer(sessionId: string, text: string): void {
  for (const l of listeners.get(sessionId) ?? []) l(text);
}

export function onFillComposer(sessionId: string, l: Listener): () => void {
  const set = listeners.get(sessionId) ?? new Set<Listener>();
  set.add(l);
  listeners.set(sessionId, set);
  return () => { set.delete(l); if (!set.size) listeners.delete(sessionId); };
}

// What a session's composer holds while you are elsewhere: switching session (ChatView remounts
// per session) or to the map must not lose a half-typed prompt. Text also goes to localStorage so
// a reload keeps it; pasted images and collapsed paste blocks go to IndexedDB (draftStore.ts, async).
export interface DraftImage { mediaType: string; dataBase64: string; preview: string }
/** `selection` is the caret/selection [start, end] in the text; memory only (a reload puts the caret at the end).
 *  `pastes`: collapsed paste blocks by number (`[Pasted #n · L lines]` tokens in the text). */
export interface Draft { text: string; images: DraftImage[]; selection?: [number, number]; pastes?: Record<string, string> }

const DRAFT_KEY = 'af.drafts';
const memory = new Map<string, Draft>();
let stored: Record<string, string> | null = null;

function storedTexts(): Record<string, string> {
  if (stored) return stored;
  try {
    const v: unknown = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? '{}');
    stored = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, string>) : {};
  } catch { stored = {}; }
  return stored;
}

export function loadDraft(sessionId: string): Draft {
  const hit = memory.get(sessionId);
  if (hit) return hit;
  const text = storedTexts()[sessionId];
  return { text: typeof text === 'string' ? text : '', images: [] };
}

export function saveDraft(sessionId: string, draft: Draft): void {
  if (draft.text || draft.images.length || Object.keys(draft.pastes ?? {}).length) memory.set(sessionId, draft); else memory.delete(sessionId);
  const texts = storedTexts();
  if ((texts[sessionId] ?? '') === draft.text) return;
  if (draft.text) texts[sessionId] = draft.text; else delete texts[sessionId];
  try { localStorage.setItem(DRAFT_KEY, JSON.stringify(texts)); } catch { /* storage full/denied: memory only */ }
}

/** Test helper: forget in-memory drafts (and the cached storage read, as after a reload). */
export function clearDraftsForTest(): void {
  memory.clear();
  stored = null;
}
