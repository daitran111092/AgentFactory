import { t, type MessageKey, type SessionState } from '@af/shared';

/** Unknown states (a newer daemon than this phone build) show as the raw state. */
export const stateLabel = (s: SessionState): string => {
  const key = `session.state.${s}` as MessageKey;
  const label = t(key);
  return label === key ? s : label;
};

/** Compact age: "now", "5m", "2h", "3d". */
export function ago(iso: string | undefined, now = Date.now()): string {
  const ms = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(ms)) return '';
  const m = Math.max(0, Math.round((now - ms) / 60000));
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

/** Last path segment of the session's working directory, as a project hint. */
export const projectOf = (cwd: string | undefined): string => (cwd ?? '').replace(/\/+$/, '').split('/').pop() ?? '';
