// ─── File viewer (read-only /api/fs) ───────────────────────────────────
export interface FsEntry { name: string; kind: 'dir' | 'file' | 'symlink'; size?: number; ignored: boolean; target?: 'dir' | 'file' | 'outside' }
/** `truncated` = number of entries dropped. */
export interface FsListResult { entries: FsEntry[]; truncated?: number }
export interface FsReadResult { content: string; size: number; truncated: boolean; binary: boolean; mtimeMs: number;
  /** Present (true) when the bytes are not valid UTF-8: content has U+FFFD substitutions, so it must not be saved back. */
  lossy?: boolean }
export interface FsWriteResult { mtimeMs: number; size: number }
export interface FsRoot { path: string; label: string; kind: 'cwd' | 'repo' | 'worktree'; exists: boolean }
export interface FsRootsResult { roots: FsRoot[]; recent: string | null; recentFile: string | null }
export type FsClientFrame = { watch: { root: string; dirs: string[]; files: string[] }[] };
export type FsServerFrame = { changed: { root: string; path: string; kind: 'dir' | 'file' }[] };
/** Every non-ignored file under a root: paths relative to it, `/`-separated. `truncated` = more existed than the limit. */
export interface FsFilesResult { files: string[]; truncated: boolean }
