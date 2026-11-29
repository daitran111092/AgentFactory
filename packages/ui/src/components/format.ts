import { isPermissionMode, type EffortLevel, type ObservedPermissionMode, type PermissionMode, type SessionState } from '@af/shared';

export const STATE_LABEL: Record<SessionState, string> = {
  new: 'Mới', running: 'Đang chạy', waiting: 'Chờ bạn', idle: 'Rảnh', suspended: 'Tạm ngưng', error: 'Lỗi',
};

const PRIMARY_KEYS = ['command', 'file_path', 'notebook_path', 'pattern', 'url', 'query', 'description', 'path'];
export function primaryArg(_name: string, input: Record<string, unknown>): string {
  for (const k of PRIMARY_KEYS) if (typeof input[k] === 'string') return input[k] as string;
  const first = Object.values(input).find((v) => typeof v === 'string');
  return typeof first === 'string' ? first : '';
}

export const fmtTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
export const fmtCost = (usd: number | null) => (usd == null ? '' : `$${usd.toFixed(usd < 1 ? 3 : 2)}`);

export const MODE_LABEL: Record<PermissionMode, string> = {
  default: 'Thủ công', acceptEdits: 'Tự sửa file', plan: 'Lập kế hoạch', auto: 'Tự động',
};
/** Spec §1 "Ý nghĩa" column, verbatim — shown as a title/hint on each mode option so "Tự động" (auto,
 *  reached in three Shift+Tab presses) isn't left unexplained in the UI (final review Minor 5). */
export const MODE_HINT: Record<PermissionMode, string> = {
  default: 'Mọi tool cần quyền đều hỏi qua hộp câu hỏi.',
  acceptEdits: 'Tự cho phép sửa file, lệnh khác vẫn hỏi.',
  plan: 'Chỉ đọc + lập kế hoạch; kết thúc bằng ExitPlanMode để xin duyệt.',
  auto: 'Claude tự quyết cho phép theo bộ phân loại của CLI; vẫn hỏi khi rủi ro.',
};
const MODE_BADGE: Record<Exclude<PermissionMode, 'default'>, string> = { acceptEdits: 'Sửa', plan: 'Kế hoạch', auto: 'Tự động' };

/** Full label; a mode the CLI reported outside the app list is shown raw (spec §3.3). */
export const modeLabel = (m: ObservedPermissionMode): string => (isPermissionMode(m) ? MODE_LABEL[m] : m);
/** Short sidebar label; null for Thủ công (spec §3.4). */
export const modeBadge = (m: ObservedPermissionMode): string | null =>
  isPermissionMode(m) ? (m === 'default' ? null : MODE_BADGE[m]) : m;
export const effortLabel = (e: EffortLevel | null): string => e ?? 'Mặc định';

/** Maps a permission mode to a compact Unicode icon + Vietnamese label for sidebar display.
 *  Returns null when mode is unset or 'default' (no icon needed for default mode).
 *  Note: 'bypassPermissions' is an observed-only mode from the CLI, not in PermissionMode. */
const MODE_ICON_MAP: Record<string, { char: string; label: string }> = {
  default: { char: '🛡', label: 'hỏi từng lần' },
  acceptEdits: { char: '✎', label: 'tự sửa file' },
  plan: { char: '📋', label: 'kế hoạch' },
  bypassPermissions: { char: '🚀', label: 'tự động' },
};
export function modeIcon(mode: string | null | undefined): { char: string; label: string } | null {
  if (!mode || mode === 'default') return null;
  return MODE_ICON_MAP[mode] ?? null;
}
