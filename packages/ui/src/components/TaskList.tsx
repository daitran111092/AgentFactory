import { t } from '@af/shared';
import { useEffect, useState } from 'react';
import type { SessionLineDTO } from '@af/shared';
import { fmtElapsed, taskRows } from './taskList.ts';

export function TaskList({ line, now: nowProp }: { line: SessionLineDTO | undefined; now?: number }) {
  // Re-render every 30s so "(4m)" moves on its own; an explicit `now` (tests) pins the clock.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (nowProp !== undefined) return;
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, [nowProp]);
  const now = nowProp ?? Date.now();
  const rows = taskRows(line);
  return (
    <section className="task-list" data-testid="task-list" aria-label="Tasks">
      {rows.length === 0 ? <p className="rc-empty">{t('task.empty')}</p> : (
        <ul>
          {rows.map((r) => {
            const t = r.since ? Date.parse(r.since) : NaN;
            return (
              <li key={r.id} className={`task-row b-${r.badge.toLowerCase()}${r.active ? ' active' : ''}`} aria-current={r.active ? 'step' : undefined}>
                <span className="task-title" title={r.title}>{r.title}</span>
                <span className="task-badge">{r.badge === 'FIX' && r.fixRounds > 0 ? `FIX ×${r.fixRounds}` : r.badge}</span>
                {r.active && !Number.isNaN(t) && <span className="task-time">{fmtElapsed(now - t)}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Tab label: "Tasks 2/5", or plain "Tasks" with none. */
export function tasksLabel(line: SessionLineDTO | undefined): string {
  const rows = taskRows(line);
  return rows.length ? `Tasks ${rows.filter((r) => r.badge === 'DONE').length}/${rows.length}` : 'Tasks';
}
