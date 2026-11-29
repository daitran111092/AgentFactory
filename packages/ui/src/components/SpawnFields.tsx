import { t } from '@af/shared';
import { useState } from 'react';

const MODES = ['default', 'acceptEdits', 'auto', 'plan'];

/** Prompt clamped to 6 lines; "Mở rộng" swaps it for an editable textarea. Shared by the single and batch spawn cards. */
export function SpawnPromptField({ value, onChange, testId }: { value: string; onChange(v: string): void; testId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {open
        ? <textarea data-testid={`${testId}-edit`} aria-label="Prompt" rows={10} value={value} onChange={(e) => onChange(e.target.value)} />
        : <code className="card-arg" data-testid={testId} style={{ display: '-webkit-box', WebkitLineClamp: 6, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{value}</code>}
      <button type="button" className="link" data-testid={`${testId}-toggle`} onClick={() => setOpen(!open)}>{open ? t('common.collapse') : t('common.expand')}</button>
    </>
  );
}

/** The 4 permission modes; an unknown mode from the payload is kept as an extra option. */
export function SpawnModeSelect({ value, original, onChange, testId }: { value: string; original: string; onChange(v: string): void; testId: string }) {
  return (
    <select data-testid={testId} aria-label={t('spawn.mode')} value={value} onChange={(e) => onChange(e.target.value)}>
      {[...(MODES.includes(original) ? [] : [original]), ...MODES].map((m) => <option key={m} value={m}>{m}</option>)}
    </select>
  );
}
