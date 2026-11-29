import { isPermissionMode, t, type EffortLevel, type ObservedPermissionMode, type PermissionMode, type SessionState } from '@af/shared';

export const stateLabel = (st: SessionState): string => t(`session.state.${st}`);

const PRIMARY_KEYS = ['command', 'file_path', 'notebook_path', 'pattern', 'url', 'query', 'description', 'path'];
export function primaryArg(_name: string, input: Record<string, unknown>): string {
  for (const k of PRIMARY_KEYS) if (typeof input[k] === 'string') return input[k] as string;
  const first = Object.values(input).find((v) => typeof v === 'string');
  return typeof first === 'string' ? first : '';
}

export const fmtTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
export const fmtCost = (usd: number | null) => (usd == null ? '' : `$${usd.toFixed(usd < 1 ? 3 : 2)}`);

/** Spec §1 "Ý nghĩa" column — shown as a title/hint on each mode option so "Auto" (reached in three Shift+Tab
 *  presses) isn't left unexplained in the UI (final review Minor 5). */
export const modeHint = (m: PermissionMode): string => t(`session.modeHint.${m}`);
const modeBadgeText = (m: Exclude<PermissionMode, 'default'>): string => t(`session.modeBadge.${m}`);

/** Full label; a mode the CLI reported outside the app list is shown raw (spec §3.3). */
export const modeLabel = (m: ObservedPermissionMode): string => (isPermissionMode(m) ? t(`session.mode.${m}`) : m);
/** Short sidebar label; null for Manual (spec §3.4). */
export const modeBadge = (m: ObservedPermissionMode): string | null =>
  isPermissionMode(m) ? (m === 'default' ? null : modeBadgeText(m)) : m;
export const effortLabel = (e: EffortLevel | null): string => e ?? t('session.effortDefault');

/** Maps a permission mode to a compact Unicode icon + English label for sidebar display.
 *  Returns null when mode is unset or 'default' (no icon needed for default mode).
 *  'bypassPermissions' (observed-only from the CLI) has no icon: nearly every session runs it. */
const MODE_ICON_CHAR: Record<string, string> = { default: '🛡', acceptEdits: '✎', plan: '📋' };
export function modeIcon(mode: string | null | undefined): { char: string; label: string } | null {
  if (!mode || mode === 'default') return null;
  const char = MODE_ICON_CHAR[mode];
  return char ? { char, label: t(`session.modeIcon.${mode as 'default' | 'acceptEdits' | 'plan'}`) } : null;
}
