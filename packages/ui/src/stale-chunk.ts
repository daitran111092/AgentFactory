// A tab opened before a release asks for chunk files the new build no longer has (the server answers index.html),
// so the dynamic import fails. Reload once to pick up the new build; if that did not help, let the caller fall back.
const CHUNK_ERROR = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i;
const KEY = 'af.staleChunkReloadAt';
const WINDOW_MS = 5 * 60_000;

/** True when it reloaded (or asked to): a chunk-load error, and no such reload in the last few minutes. */
export function reloadForStaleChunk(e: unknown, reload: () => void = () => location.reload(), now = Date.now()): boolean {
  if (!CHUNK_ERROR.test(e instanceof Error ? e.message : String(e))) return false;
  let last = NaN;
  try { const v = sessionStorage.getItem(KEY); if (v !== null) last = Number(v); } catch { /* storage off: still reload */ }
  if (now - last < WINDOW_MS) return false;
  try { sessionStorage.setItem(KEY, String(now)); } catch { /* ignore */ }
  reload();
  return true;
}
