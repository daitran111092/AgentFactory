import { useSyncExternalStore } from 'react';
import { VENDORS, isEffortLevel, isModelId, t, type Vendor, isPermissionMode, nextPermissionMode, type EffortLevel, type PermissionMode, type SessionDTO, type SessionSettingsPatch } from '@af/shared';
import { Api } from '../api.ts';
import { store } from './store.ts';
import { pushNotice } from './reduce.ts';

/** Stores the PATCH response unless a newer session.updated already arrived over the WebSocket. */
function mergeSession(s: SessionDTO): void {
  store.set((st) => {
    const cur = st.sessions[s.id];
    if (cur && cur.updatedAt > s.updatedAt) return st;
    return { ...st, sessions: { ...st.sessions, [s.id]: s } };
  });
}

/**
 * Shared per-session in-flight tracker: the chat header's selects (SessionControls) and Shift+Tab
 * (cycleMode) both change settings through `applySettings` below, so both must see the same "a
 * PATCH for this session is already in flight" flag — otherwise a select change during a Shift+Tab
 * cycle (or vice versa) could fire a second, overlapping PATCH (fix round 1).
 */
const busySessions = new Set<string>();
const busySubs = new Set<() => void>();
function setBusy(sessionId: string, v: boolean): void {
  if (v === busySessions.has(sessionId)) return;
  if (v) busySessions.add(sessionId); else busySessions.delete(sessionId);
  busySubs.forEach((f) => f());
}
/** True while a settings PATCH for this session is in flight, from any source (a select or Shift+Tab). */
export function useSettingsBusy(sessionId: string): boolean {
  return useSyncExternalStore(
    (onChange) => { busySubs.add(onChange); return () => busySubs.delete(onChange); },
    () => busySessions.has(sessionId),
  );
}

/** Non-hook version of the same check, for a caller that must decide *before* calling applySettings
 *  whether to surface its own message instead of firing a PATCH that would just be silently dropped
 *  (e.g. approvePlan's post-answer mode switch, final review Minor 2). */
export function isSettingsBusy(sessionId: string): boolean {
  return busySessions.has(sessionId);
}

/** PATCH /api/sessions/:id/settings. Ignored (no-op) while another change for this session is
 *  already in flight — the single choke point both SessionControls and cycleMode go through.
 *  Failure ⇒ notice (spec §3.4); returns whether it was applied. */
export async function applySettings(sessionId: string, patch: SessionSettingsPatch): Promise<boolean> {
  if (busySessions.has(sessionId)) return false;
  setBusy(sessionId, true);
  try {
    const r = await Api.updateSettings(sessionId, patch);
    mergeSession(r.session);
    if (r.appliesOnRestart) store.set((s) => pushNotice(s, t('session.effortDefaultNotice')));
    return true;
  } catch (e) {
    store.set((s) => pushNotice(s, t('session.modeChangeFailed', { reason: (e as Error).message })));
    return false;
  } finally {
    setBusy(sessionId, false);
  }
}

/** Shift+Tab: next mode after the stored one. Ignored while any settings change for this session
 *  (this or a select) is in flight (no double step, no race with a select change). */
export async function cycleMode(sessionId: string): Promise<void> {
  const s = store.get().sessions[sessionId];
  if (!s || busySessions.has(sessionId)) return;
  await applySettings(sessionId, { permissionMode: nextPermissionMode(s.permissionMode) });
}

export const NEW_SESSION_SETTINGS_KEY = 'af_new_session_settings';
/** `models`: last model picked per vendor (absent = the CLI default). */
export interface NewSessionDefaults { permissionMode: PermissionMode; effort: EffortLevel | null; models: Partial<Record<Vendor, string>> }
const DEFAULTS: NewSessionDefaults = { permissionMode: 'default', effort: null, models: {} };

/** Last choice in "Session mới"; corrupt/unknown values fall back to the defaults. */
export function loadNewSessionDefaults(): NewSessionDefaults {
  try {
    const raw = JSON.parse(localStorage.getItem(NEW_SESSION_SETTINGS_KEY) ?? 'null') as Record<string, unknown> | null;
    return {
      permissionMode: isPermissionMode(raw?.permissionMode) ? raw.permissionMode : DEFAULTS.permissionMode,
      effort: isEffortLevel(raw?.effort) ? raw.effort : DEFAULTS.effort,
      models: Object.fromEntries(VENDORS.flatMap((v) => {
        const m = (raw?.models as Record<string, unknown> | undefined)?.[v];
        return isModelId(m) ? [[v, m]] : [];
      })),
    };
  } catch {
    return DEFAULTS;
  }
}

export function saveNewSessionDefaults(v: NewSessionDefaults): void {
  try { localStorage.setItem(NEW_SESSION_SETTINGS_KEY, JSON.stringify(v)); } catch { /* storage unavailable */ }
}
