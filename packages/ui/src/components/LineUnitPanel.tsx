import { t } from '@af/shared';
import { useEffect, useState } from 'react';
import type { LineUnit, SessionLineDTO, LinePr } from '@af/shared';
import { Api } from '../api.ts';
import { CI_VIEW, buildNo, ciDuration } from '../line/ci.ts';

const KIND = (): Record<LineUnit['kind'], string> => ({ idea: t('line.bandIdea'), spec: '📄 Spec', plan: t('line.bandPlan'), task: '◆ Task', rocket: '🚀 Rocket' });

/** One PR of a rocket (spec ci-status §5): `PR #64 ↗  ✓ CI (4m 41s)  #79 ↗`. */
function PrRow({ p, now }: { p: LinePr; now: number }) {
  const v = CI_VIEW[p.ci], d = ciDuration(p, now), no = buildNo(p.buildUrl);
  const state = p.ci === 'open' ? t('line.ciOpen', { base: p.base ?? '…' }) : p.ci === 'closed' ? t('line.prClosed') : p.ci === 'no-ci' ? t('line.noCi')
    : `${v.symbol} CI${d ? ` (${d})` : ''}`;
  return (
    <li data-testid={`wf-pr-${p.number}`}>
      <a href={p.url} target="_blank" rel="noopener noreferrer" data-testid={`wf-pr-link-${p.number}`}>PR #{p.number} ↗</a>{' '}
      <span className={`wf-ci ${v.tone}`}>{state}</span>
      {(p.ci === 'failure' || p.ci === 'error') && p.desc ? <> <span className="wf-ci-desc">"{p.desc}"</span></> : null}
      {p.buildUrl ? <> <a href={p.buildUrl} target="_blank" rel="noopener noreferrer" data-testid={`wf-pr-build-${p.number}`}>{no ? `#${no}` : 'build'} ↗</a></> : null}
    </li>
  );
}

/** Right-column detail for one line unit: lineage (clickable), path, ledger lines, outcome (spec session-line §6). */
export function LineUnitPanel({ line, id, onSelect, onClose, onOpenChat }:
  { line: SessionLineDTO; id: string; onSelect(id: string): void; onClose(): void; onOpenChat(sessionId: string): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setError(null); setBusy(false); }, [id]);
  const worker = id.startsWith('worker:') ? line.workers.find((w) => `worker:${w.ref}` === id) : undefined;
  const u = line.units.find((x) => x.id === id);
  if (!u && !worker) return null;
  const chain: LineUnit[] = [];
  for (let p = u; p; p = p.parentId ? line.units.find((x) => x.id === p!.parentId) : undefined) chain.unshift(p);
  const confirm = () => {
    setBusy(true); setError(null);
    Api.confirmUnit(line.sessionId, id).then(onClose, (e: unknown) => { setBusy(false); setError(e instanceof Error ? e.message : String(e)); });
  };
  return (
    <aside className="agent-panel wf-panel" data-testid="wf-unit-panel">
      <header>
        <b>{worker ? `${worker.role}` : `${KIND()[u!.kind]} · ${u!.title}`}</b>
        <button type="button" className="ghost-icon" aria-label={t('common.close')} onClick={onClose}>×</button>
      </header>
      {worker && <p>{worker.description}</p>}
      {u && (
        <>
          <nav className="wf-lineage" aria-label={t('line.lineageAria')}>
            {chain.map((c, i) => (
              <span key={c.id}>
                {i > 0 && <span aria-hidden> › </span>}
                <button type="button" className="btn" data-testid={`wf-lineage-${c.id}`} aria-current={c.id === u.id ? 'true' : undefined}
                  onClick={() => onSelect(c.id)}>{KIND()[c.kind].split(' ')[0]} {c.title}</button>
              </span>
            ))}
          </nav>
          <p><span className={`pill ${u.state === 'active' ? 'running' : 'idle'}`}>{u.station}{u.state === 'active' ? ` · ${t('line.subRunning')}` : ''}</span>
            {u.outcome && <span className="wf-badge done"> {u.outcome}</span>}
            {!!u.fixRounds && <span className="wf-fixes"> {t('line.fixRounds', { n: u.fixRounds })}</span>}</p>
          {u.prs?.length ? <ul className="wf-prs" data-testid="wf-prs">{u.prs.map((p) => <PrRow key={`${p.repo}#${p.number}`} p={p} now={Date.now()} />)}</ul> : null}
          {u.path && <p><code>{u.path}</code></p>}
          {u.total !== undefined && <p>{u.doneCount ?? 0}/{u.total} task</p>}
          {u.lines?.length ? <ol className="wf-lines">{u.lines.map((l, i) => <li key={i}><code>{l}</code></li>)}</ol> : null}
          {u.kind === 'rocket' && u.station === 'delivered' && (
            <button type="button" className="btn" data-testid="wf-confirm" disabled={busy} onClick={confirm}>Confirm</button>
          )}
          {error && <p className="error">{error}</p>}
        </>
      )}
      <button type="button" className="btn" onClick={() => onOpenChat(line.sessionId)}>{t('line.openChat')}</button>
    </aside>
  );
}
