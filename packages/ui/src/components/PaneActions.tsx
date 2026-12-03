import { t } from '@af/shared';
import type { Dir } from '../state/desks.ts';
import { FileIcon, UI_ICONS } from '../files/fileIcons.tsx';
import { CloseIcon } from './icons.tsx';

/** Pane header buttons: split (one pane), add a pane (2–3), closed-at-4 notice, ✕ (2+). */
export function PaneActions({ count, onSplit, onAdd, onClose }: { count: number; onSplit(dir: Dir): void; onAdd(): void; onClose(): void }) {
  return (
    <>
      {count === 1 && <>
        <button type="button" className="ghost-icon head-icon" aria-label={t('pane.splitRight')} data-tip={t('pane.splitRight')} onClick={() => onSplit('row')}><FileIcon icon={UI_ICONS.layout} /></button>
        <button type="button" className="ghost-icon head-icon pane-split-down" aria-label={t('pane.splitDown')} data-tip={t('pane.splitDown')} onClick={() => onSplit('col')}><FileIcon icon={UI_ICONS.layout} /></button>
      </>}
      {count >= 2 && (
        <button type="button" className="btn xs" aria-label={t('pane.add')} disabled={count >= 4} title={count >= 4 ? t('pane.max') : t('pane.add')} onClick={onAdd}>{t('pane.add')}</button>
      )}
      {count >= 2 && <button type="button" className="ghost-icon head-icon" aria-label={t('pane.close')} data-tip={t('pane.close')} onClick={onClose}><CloseIcon /></button>}
    </>
  );
}
