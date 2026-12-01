// Pure text helpers for the Composer: popup triggers (`/command`, `@file`), collapsed paste blocks and the size counter.

/** What the caret is completing: a slash command (only at the very start) or an `@file` mention (at a word start). */
export interface Trigger { kind: 'slash' | 'mention'; start: number; end: number; query: string }

export function triggerAt(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret);
  const slash = /^\/(\S*)$/.exec(before);
  if (slash) return { kind: 'slash', start: 0, end: caret, query: slash[1] };
  const mention = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (mention) return { kind: 'mention', start: caret - mention[1].length - 1, end: caret, query: mention[1] };
  return null;
}

/** Replaces [start, end) with `insert`; the caret goes right after it. */
export function replaceRange(text: string, start: number, end: number, insert: string): { text: string; caret: number } {
  return { text: text.slice(0, start) + insert + text.slice(end), caret: start + insert.length };
}

/** `@path` as the CLI reads it: quoted when it has whitespace. */
export const mentionOf = (path: string): string => (/\s/.test(path) ? `@"${path}"` : `@${path}`);

/** `abs` relative to `cwd` when inside it, else unchanged. */
export function relativeTo(cwd: string | undefined, abs: string): string {
  if (!cwd) return abs;
  const base = cwd.replace(/\/+$/, '');
  return abs.startsWith(base + '/') ? abs.slice(base.length + 1) : abs;
}

// ---- Collapsed paste blocks ---------------------------------------------------------------------------------

export const PASTE_MIN_LINES = 30;
export const PASTE_MIN_CHARS = 3000;
const TOKEN_RE = /\[Pasted #(\d+) · \d+ lines\]/g;

export const lineCount = (s: string): number => s.split('\n').length;
export const shouldCollapse = (s: string): boolean => lineCount(s) >= PASTE_MIN_LINES || s.length >= PASTE_MIN_CHARS;
export const pasteToken = (id: number, lines: number): string => `[Pasted #${id} · ${lines} lines]`;

/** Next free block number (1-based). */
export function nextPasteId(pastes: Record<string, string>): number {
  return Object.keys(pastes).reduce((m, k) => Math.max(m, Number(k) || 0), 0) + 1;
}

/** Tokens replaced by their content; a token without content stays as typed. */
export function expandPastes(text: string, pastes: Record<string, string>): string {
  return text.replace(TOKEN_RE, (tok, id: string) => pastes[id] ?? tok);
}

/** Only the blocks whose token is still in the text. Same object back when nothing was dropped. */
export function prunePastes(text: string, pastes: Record<string, string>): Record<string, string> {
  const live = new Set([...text.matchAll(TOKEN_RE)].map((m) => m[1]));
  const keys = Object.keys(pastes);
  if (keys.every((k) => live.has(k))) return pastes;
  return Object.fromEntries(keys.filter((k) => live.has(k)).map((k) => [k, pastes[k]]));
}

// ---- Size counter ---------------------------------------------------------------------------------------------

export const COUNTER_MIN_CHARS = 2000;

/** `12,345 chars · ~3.1k tokens` (tokens ≈ chars / 4), or null below the threshold. */
export function sizeLabel(chars: number): string | null {
  if (chars < COUNTER_MIN_CHARS) return null;
  const tokens = chars / 4;
  const tk = tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(Math.round(tokens));
  return `${chars.toLocaleString('en-US')} chars · ~${tk} tokens`;
}
