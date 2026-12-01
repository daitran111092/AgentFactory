import { useState } from 'react';
import { CLAUDE_MODELS, EFFORT_LEVELS, PERMISSION_MODES, isPermissionMode, type EffortLevel, type PermissionMode, type SessionDTO, type SessionSettingsPatch, t } from '@af/shared';
import { applySettings, useSettingsBusy } from '../state/settings.ts';
import { modeHint, modeLabel, effortLabel } from './format.ts';
import { Select, type SelectOption } from './Select.tsx';

/** The four app modes — shared by SessionControls and NewSession. Each carries a `title` hint
 *  (spec §1 "Ý nghĩa") so "Tự động" and the others aren't left unexplained (final review Minor 5). */
export function modeOptions(): SelectOption[] {
  return PERMISSION_MODES.map((m) => ({ value: m, label: modeLabel(m), title: modeHint(m) }));
}
/** "Mặc định" (null ⇒ '') + the effort levels — shared by SessionControls and NewSession. */
export function effortOptions(): SelectOption[] {
  return [{ value: '', label: effortLabel(null) }, ...EFFORT_LEVELS.map((l) => ({ value: l, label: effortLabel(l) }))];
}

/** "Default" ('' ⇒ the CLI's own model) + the Claude models. A stored id outside the list (e.g. an
 *  alias saved by an older build) is still shown so the select reflects what will run. */
export function modelOptions(current?: string | null): SelectOption[] {
  const known = CLAUDE_MODELS.some((m) => m.id === current);
  return [
    { value: '', label: t('session.modelDefault') },
    ...CLAUDE_MODELS.map((m) => ({ value: m.id, label: m.label })),
    ...(current && !known ? [{ value: current, label: current }] : []),
  ];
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
      <Select data-testid="mode-select" aria-label={t('session.permissionMode')} title={t('session.permissionModeHint')}
        value={mode} disabled={busy}
        options={[...(isPermissionMode(mode) ? [] : [{ value: mode, label: mode, disabled: true }]), ...modeOptions()]}
        onChange={(v) => void change({ permissionMode: v as PermissionMode })} />
      <Select data-testid="effort-select" aria-label="Effort" title="Effort"
        value={effort ?? ''} disabled={busy} options={effortOptions()}
        onChange={(v) => void change({ effort: v === '' ? null : (v as EffortLevel) })} />
    </div>
  );
}
