import { t } from '@af/shared';
import { useEffect, useMemo, useState } from 'react';
import type { SessionLineDTO } from '@af/shared';
import { fmtElapsed, splitClosed, taskRows, type TaskRow } from './taskList.ts';

interface Props {
  line: SessionLineDTO | undefined;
  now?: number;
  /** Unit ids the user closed in this session; DONE ones move into the collapsed Closed group. */
  closedIds?: readonly string[];
  onClose?: (unitIds: string[]) => void;
  onReopen?: (unitId: string) => void;
}

const NO_IDS: readonly string[] = [];

export function TaskList({ line, now: nowProp, closedIds = NO_IDS, onClose, onReopen }: Props) {
  // Re-render every 30s so "(4m)" moves on its own; an explicit `now` (tests) pins the clock.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (nowProp !== undefined) return;
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, [nowProp]);
  const [showClosed, setShowClosed] = useState(false);
  const now = nowProp ?? Date.now();
  const rows = taskRows(line);
  const closedSet = useMemo(() => new Set(closedIds), [closedIds]);
  const { open, closed } = splitClosed(rows, closedSet);
  const doneOpen = open.filter((r) => r.badge === 'DONE').map((r) => r.id);
  const row = (r: TaskRow, isClosed: boolean) => {
    const t0 = r.since ? Date.parse(r.since) : NaN;
    return (
      <li key={r.id} className={`task-row b-${r.badge.toLowerCase()}${r.active ? ' active' : ''}${isClosed ? ' closed' : ''}`} aria-current={r.active ? 'step' : undefined}>
        <span className="task-title" title={r.title}>{r.title}</span>
        <span className="task-badge">{r.badge === 'FIX' && r.fixRounds > 0 ? `FIX ×${r.fixRounds}` : r.badge}</span>
        {r.active && !isClosed && !Number.isNaN(t0) && <span className="task-time">{fmtElapsed(now - t0)}</span>}
        {isClosed ? onReopen && <button type="button" className="task-x" aria-label={t('task.reopen')} title={t('task.reopen')} onClick={() => onReopen(r.id)}>↺</button>
          : r.badge === 'DONE' && onClose && <button type="button" className="task-x" aria-label={t('task.close')} title={t('task.close')} onClick={() => onClose([r.id])}>×</button>}
      </li>
    );
  };
  return (
    <section className="task-list" data-testid="task-list" aria-label="Tasks">
      {rows.length === 0 ? <p className="rc-empty">{t('task.empty')}</p> : (
        <>
          {onClose && doneOpen.length > 0 && (
            <div className="task-head">
              <button type="button" className="btn-link" onClick={() => onClose(doneOpen)}>{t('task.closeDone')}</button>
            </div>
          )}
          {open.length ? <ul>{open.map((r) => row(r, false))}</ul> : <p className="rc-empty">{t('task.allClosed')}</p>}
          {closed.length > 0 && (
            <div className="task-closed">
              <button type="button" className="task-closed-toggle" aria-expanded={showClosed} onClick={() => setShowClosed((v) => !v)}>
                <span aria-hidden="true">{showClosed ? '▾ ' : '▸ '}</span>{t('task.closedGroup', { n: closed.length })}
              </button>
              {showClosed && <ul>{closed.map((r) => row(r, true))}</ul>}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** Tab label: "Tasks 2/5", or plain "Tasks" with none. */
export function tasksLabel(line: SessionLineDTO | undefined): string {
  const rows = taskRows(line);
  return rows.length ? `Tasks ${rows.filter((r) => r.badge === 'DONE').length}/${rows.length}` : 'Tasks';
}
