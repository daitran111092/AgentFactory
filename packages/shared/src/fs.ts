// ─── File viewer (read-only /api/fs) ───────────────────────────────────
export interface FsEntry { name: string; kind: 'dir' | 'file' | 'symlink'; size?: number; ignored: boolean; target?: 'dir' | 'file' | 'outside' }
/** `truncated` = number of entries dropped. */
export interface FsListResult { entries: FsEntry[]; truncated?: number }
export interface FsReadResult { content: string; size: number; truncated: boolean; binary: boolean }
export interface FsRoot { path: string; label: string; kind: 'cwd' | 'repo' | 'worktree'; exists: boolean }
export interface FsRootsResult { roots: FsRoot[]; recent: string | null; recentFile: string | null }
export type FsClientFrame = { watch: { root: string; dirs: string[]; files: string[] }[] };
export type FsServerFrame = { changed: { root: string; path: string; kind: 'dir' | 'file' }[] };
/** Every non-ignored file under a root: paths relative to it, `/`-separated. `truncated` = more existed than the limit. */
export interface FsFilesResult { files: string[]; truncated: boolean }
