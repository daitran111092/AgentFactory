import { useState } from 'react';
import { CLAUDE_MODELS, EFFORT_LEVELS, PERMISSION_MODES, isPermissionMode, type EffortLevel, type PermissionMode, type SessionDTO, type SessionSettingsPatch, t } from '@af/shared';
import { applySettings, useSettingsBusy } from '../state/settings.ts';
import { modeHint, modeLabel, effortLabel } from './format.ts';

/** The four app modes, as <option>s — shared by SessionControls and NewSession. Each carries a
 *  `title` hint (spec §1 "Ý nghĩa") so "Tự động" and the others aren't left unexplained (final
 *  review Minor 5). */
export function ModeOptions() {
  return <>{PERMISSION_MODES.map((m) => <option key={m} value={m} title={modeHint(m)}>{modeLabel(m)}</option>)}</>;
}
/** "Mặc định" (null) + the effort levels, as <option>s — shared by SessionControls and NewSession. */
export function EffortOptions() {
  return (
    <>
      <option value="">{effortLabel(null)}</option>
      {EFFORT_LEVELS.map((l) => <option key={l} value={l}>{effortLabel(l)}</option>)}
    </>
  );
}

/** "Default" (null ⇒ the CLI's own model) + the Claude models, as <option>s. A stored id outside the list
 *  (e.g. an alias saved by an older build) is still shown so the select reflects what will run. */
export function ModelOptions({ current }: { current?: string | null }) {
  const known = CLAUDE_MODELS.some((m) => m.id === current);
  return (
    <>
      <option value="">{t('session.modelDefault')}</option>
      {CLAUDE_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
      {current && !known && <option value={current}>{current}</option>}
    </>
  );
}

/** Chat header: permission mode + effort (spec §3.4). The store is the truth; `pending` only shows
 *  the choice in flight. `busy` also reflects a Shift+Tab cycle (or the other select) in flight —
 *  the two share one in-flight guard in state/settings.ts so they never race each other. */
export function SessionControls({ session }: { session: SessionDTO }) {
  const [pending, setPending] = useState<SessionSettingsPatch | null>(null);
  const busy = useSettingsBusy(session.id);
  const mode = pending?.permissionMode ?? session.permissionMode;
  const effort = pending && pending.effort !== undefined ? pending.effort : session.effort;

  const change = async (patch: SessionSettingsPatch) => {
    if (busy) return; // another change for this session (the other select, or Shift+Tab) is already in flight
    setPending(patch);
    await applySettings(session.id, patch); // failure ⇒ notice; clearing `pending` falls back to the store's value
    setPending(null);
  };

  return (
    <div className="session-controls" data-testid="session-controls">
      <select data-testid="mode-select" aria-label={t('session.permissionMode')} title={t('session.permissionModeHint')}
        value={mode} disabled={busy}
        onChange={(e) => void change({ permissionMode: e.target.value as PermissionMode })}>
        {!isPermissionMode(mode) && <option value={mode} disabled>{mode}</option>}
        <ModeOptions />
      </select>
      <select data-testid="effort-select" aria-label="Effort" title="Effort"
        value={effort ?? ''} disabled={busy}
        onChange={(e) => void change({ effort: e.target.value === '' ? null : (e.target.value as EffortLevel) })}>
        <EffortOptions />
      </select>
    </div>
  );
}
