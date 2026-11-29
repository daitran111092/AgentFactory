import type { SessionState } from '@af/shared';

export const STATE_LABEL: Record<SessionState, string> = {
  new: 'Mới', running: 'Chạy', waiting: 'Chờ', idle: 'Rảnh', suspended: 'Ngủ', error: 'Lỗi', done: 'Xong',
};

/** Compact age: "now", "5m", "2h", "3d". */
export function ago(iso: string | undefined, now = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) return '';
  const m = Math.max(0, Math.round((now - t) / 60000));
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

/** Last path segment of the session's working directory, as a project hint. */
export const projectOf = (cwd: string | undefined): string => (cwd ?? '').replace(/\/+$/, '').split('/').pop() ?? '';
