import { useState } from 'react';
import { t, type Interaction, type RelayProject, type SessionDTO, type SessionGroupDTO } from '@af/shared';
import { stateLabel, ago, projectOf } from '../format.ts';

const ACTIVE = new Set(['running', 'waiting']);
const OTHER = '__other';
const COLLAPSED_KEY = 'relay-collapsed';

/** Collapsed projects (`p:<id>`) and groups (`g:<id>`), plus *expanded* Archived sections (`a:<id>`), kept on the phone. */
function loadToggles(): Set<string> {
  try { const v: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]'); return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []); }
  catch { return new Set(); }
}

/** Sections: project → ungrouped, then every group of the project by name (empty ones too), then a collapsed Archived (N).
 *  Projects with live sessions come first (most urgent first), then the rest by name. Inside every bucket: waiting on an
 *  answer first, then running/waiting, then the most recently updated. Projects, groups and Archived fold on tap. */
export function SessionList({ sessions, interactions = [], projects = [], groups = [], synced = true, onOpen, onNew }: {
  sessions: SessionDTO[]; interactions?: Interaction[]; projects?: RelayProject[]; groups?: SessionGroupDTO[]; synced?: boolean;
  onOpen: (id: string) => void; onNew?: (projectId: string) => void;
}) {
  const [toggles, setToggles] = useState(loadToggles);
  const flip = (key: string) => setToggles((cur) => {
    const next = new Set(cur);
    if (!next.delete(key)) next.add(key);
    try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next])); } catch { /* private mode */ }
    return next;
  });

  const asks = new Map<string, number>();
  for (const i of interactions) if (i.sessionId) asks.set(i.sessionId, (asks.get(i.sessionId) ?? 0) + 1);
  const rank = (s: SessionDTO) => (asks.has(s.id) ? 0 : ACTIVE.has(s.state) ? 1 : 2);
  const byUrgency = (a: SessionDTO, b: SessionDTO) => rank(a) - rank(b) || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
  const shown = sessions.filter((s) => !s.archivedAt).sort(byUrgency);
  const archived = sessions.filter((s) => s.archivedAt).sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));

  const pname = new Map(projects.map((p) => [p.id, p.name]));
  const keyOf = (s: SessionDTO) => (pname.has(s.projectId) ? s.projectId : OTHER);
  const bucket = (list: SessionDTO[]) => {
    const m = new Map<string, SessionDTO[]>();
    for (const s of list) m.set(keyOf(s), [...(m.get(keyOf(s)) ?? []), s]);
    return m;
  };
  const live = bucket(shown);
  const old = bucket(archived);
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });
  // Sessions are already sorted, so a project's first session is its most urgent: order projects by it.
  const liveIds = [...live.entries()].sort(([, a], [, b]) => byUrgency(a[0]!, b[0]!)).map(([id]) => id);
  const restIds = [...projects.map((p) => p.id), ...(old.has(OTHER) ? [OTHER] : [])].filter((id) => !live.has(id))
    // "Other" (no project) always closes the idle list, whatever its label sorts as.
    .sort((a, b) => Number(a === OTHER) - Number(b === OTHER) || byName(pname.get(a) ?? '', pname.get(b) ?? ''));

  const card = (s: SessionDTO) => {
    const n = asks.get(s.id) ?? 0;
    return (
      <li key={s.id}>
        <button className={`s-card cut ${n ? 'attn' : ''} ${s.state}`} onClick={() => onOpen(s.id)}>
          <span className="s-title">{s.title || s.id}</span>
          <span className="s-meta">
            <span className={`chip ${s.state}`}>{stateLabel(s.state)}</span>
            {n > 0 && <span className="badge cut">? {n}</span>}
            {!pname.has(s.projectId) && <span className="proj">{projectOf(s.cwd)}</span>}
            <span className="ago">{ago(s.updatedAt)}</span>
          </span>
        </button>
      </li>
    );
  };

  const section = (pid: string) => {
    const list = live.get(pid) ?? [];
    const arch = old.get(pid) ?? [];
    const open = !toggles.has(`p:${pid}`);
    const pgroups = groups.filter((g) => g.projectId === pid).sort((a, b) => byName(a.name, b.name));
    const known = new Set(pgroups.map((g) => g.id));
    const loose = list.filter((s) => !s.groupId || !known.has(s.groupId));
    const archOpen = toggles.has(`a:${pid}`);
    return (
      <section key={pid} className="p-sec">
        <div className="p-head">
          <button className="p-toggle" data-testid="p-toggle" aria-expanded={open} onClick={() => flip(`p:${pid}`)}>
            <span className="p-name">{pid === OTHER ? t('relay.other') : pname.get(pid)}</span>
          </button>
          <span className="p-count">{list.length}</span>
          {onNew && pid !== OTHER && <button className="p-new" data-testid="p-new" aria-label={t('session.new')} onClick={() => onNew(pid)}>+</button>}
        </div>
        {open && (
          <>
            {loose.length > 0 && <ul className="session-list">{loose.map(card)}</ul>}
            {pgroups.map((g) => {
              const inG = list.filter((s) => s.groupId === g.id);
              const gOpen = !toggles.has(`g:${g.id}`);
              return (
                <div key={g.id} className="g-sec">
                  <button className="g-toggle" data-testid="g-toggle" aria-expanded={gOpen} onClick={() => flip(`g:${g.id}`)}>
                    <span className="g-head">{g.name}</span><span className="g-count">{inG.length}</span>
                  </button>
                  {gOpen && inG.length > 0 && <ul className="session-list">{inG.map(card)}</ul>}
                </div>
              );
            })}
            {arch.length > 0 && (
              <div className="a-sec">
                <button className="a-toggle" data-testid="p-archived" aria-expanded={archOpen} onClick={() => flip(`a:${pid}`)}>Archived ({arch.length})</button>
                {archOpen && <ul className="session-list">{arch.map(card)}</ul>}
              </div>
            )}
          </>
        )}
      </section>
    );
  };

  return (
    <>
      <div className="list-head"><h1>Sessions</h1><span>{shown.length}</span></div>
      {!synced && <div className="sync-note">{t('relay.syncing')}</div>}
      {sessions.length === 0 && projects.length === 0 && <div className="empty">{t('relay.noSessions')}</div>}
      {[...liveIds, ...restIds].map(section)}
    </>
  );
}
