import { t } from '@af/shared';
import { useState } from 'react';
import type { InteractionAnswer, SpawnBatchRow } from '@af/shared';
import { SpawnModeSelect, SpawnPromptField } from './SpawnFields.tsx';

interface Edit { include: boolean; prompt: string | null; mode: string | null }
const fresh = (): Edit => ({ include: true, prompt: null, mode: null });

/** Batch spawn approval ("Chia thành N session"): per-row include / prompt / mode; only changes are sent. */
export function SpawnBatchCard({ rows, busy, onSend }: { rows: SpawnBatchRow[]; busy: boolean; onSend(a: InteractionAnswer): void }) {
  const [edits, setEdits] = useState<Edit[]>(() => rows.map(fresh));
  const [itemsOpen, setItemsOpen] = useState<Record<number, boolean>>({});
  const patch = (idx: number, p: Partial<Edit>) => setEdits((cur) => cur.map((e, k) => (k === idx ? { ...e, ...p } : e)));
  const promptOf = (idx: number) => edits[idx].prompt ?? rows[idx].prompt;
  const checked = rows.map((_, idx) => idx).filter((idx) => edits[idx].include);
  const blank = checked.some((idx) => promptOf(idx).trim() === '');

  function create() {
    const out: { index: number; include: boolean; prompt?: string; permissionMode?: string }[] = [];
    rows.forEach((r, idx) => {
      const e = edits[idx];
      if (!e.include) { out.push({ index: idx, include: false }); return; }
      const prompt = e.prompt !== null && e.prompt !== r.prompt ? e.prompt : undefined;
      const permissionMode = e.mode !== null && e.mode !== r.permissionMode ? e.mode : undefined;
      if (prompt !== undefined || permissionMode !== undefined) out.push({ index: idx, include: true, ...(prompt !== undefined ? { prompt } : {}), ...(permissionMode !== undefined ? { permissionMode } : {}) });
    });
    onSend({ kind: 'spawn_batch', decision: 'create', rows: out });
  }

  return (
    <>
      <p className="card-q" data-testid="batch-title">{t('notify.spawnBatch', { n: rows.length })}</p>
      {rows.map((r, idx) => (
        <div key={idx} className="card-question" data-testid="batch-row" style={{ overflowWrap: 'anywhere', minWidth: 0 }}>
          <label>
            <input type="checkbox" data-testid="batch-include" aria-label={t('spawn.createAria', { title: r.title })} checked={edits[idx].include} onChange={(e) => patch(idx, { include: e.target.checked })} />
            {' '}<b>{r.title}</b>
          </label>
          <small> {r.projectName}</small>
          {r.items.length > 0 && (
            <div>
              <button type="button" className="link" data-testid="batch-items-toggle" onClick={() => setItemsOpen((c) => ({ ...c, [idx]: !c[idx] }))}>
                {t('spawn.items', { n: r.items.length })} {itemsOpen[idx] ? '▾' : '▸'}
              </button>
              {itemsOpen[idx] && <ul data-testid="batch-items">{r.items.map((it, k) => <li key={k} style={{ overflowWrap: 'anywhere', minWidth: 0 }}>{it}</li>)}</ul>}
            </div>
          )}
          <SpawnPromptField testId="batch-prompt" value={promptOf(idx)} onChange={(v) => patch(idx, { prompt: v })} />
          <SpawnModeSelect testId="batch-mode" original={r.permissionMode} value={edits[idx].mode ?? r.permissionMode} onChange={(v) => patch(idx, { mode: v })} />
        </div>
      ))}
      <div className="card-actions">
        <button type="button" className="btn primary" data-testid="batch-create" disabled={busy || checked.length === 0 || blank} onClick={create}>{t('spawn.createRunN', { n: checked.length })}</button>
        <button type="button" className="btn" data-testid="batch-deny" disabled={busy} onClick={() => onSend({ kind: 'spawn_batch', decision: 'deny', rows: [] })}>{t('interaction.deny')}</button>
      </div>
    </>
  );
}
