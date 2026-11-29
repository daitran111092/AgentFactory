import { Api, ConflictError } from '../api.ts';
import { getBuffer, setBuffer } from './state.ts';

/** Writes the tab's buffer (no-op when clean or already saving). 409 ⇒ conflict banner; other errors stay inline, buffer kept dirty. */
export async function saveFile(root: string, path: string): Promise<void> {
  const b = getBuffer(root, path);
  if (!b || !b.dirty || b.saving) return;
  setBuffer(root, path, { ...b, saving: true, error: undefined });
  try {
    const r = await Api.writeFile(root, path, b.content, b.baseMtimeMs);
    const cur = getBuffer(root, path);
    if (!cur) return; // tab closed meanwhile
    // Kept (clean) so the editor shows the saved text until the next read replaces it; typed-on edits stay dirty.
    setBuffer(root, path, cur.content === b.content
      ? { content: b.content, baseMtimeMs: r.mtimeMs, dirty: false }
      : { ...cur, baseMtimeMs: r.mtimeMs, diskMtimeMs: undefined, saving: false });
  } catch (e) {
    const cur = getBuffer(root, path);
    if (!cur) return;
    if (e instanceof ConflictError) setBuffer(root, path, { ...cur, saving: false, diskMtimeMs: e.mtimeMs });
    else setBuffer(root, path, { ...cur, saving: false, error: e instanceof Error ? e.message : String(e) });
  }
}

/** Cmd/Ctrl+S (not Alt/Shift) — browsers' "Save page" is blocked by the caller. */
export const isSaveKey = (e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): boolean =>
  (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's';
