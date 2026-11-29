import type { Interaction, RelayProject, SessionDTO, SessionGroupDTO } from '@af/shared';
import { STATE_LABEL, ago, projectOf } from '../format.ts';

const ACTIVE = new Set(['running', 'waiting']);
const OTHER = '__other';

/** Archived sessions hidden. Sections: project → (ungrouped, then groups by name). Inside every bucket and between
 *  projects: waiting on an answer first, then running/waiting, then the most recently updated. */
export function SessionList({ sessions, interactions = [], projects = [], groups = [], synced = true, onOpen }: {
  sessions: SessionDTO[]; interactions?: Interaction[]; projects?: RelayProject[]; groups?: SessionGroupDTO[]; synced?: boolean;
  onOpen: (id: string) => void;
}) {
  const asks = new Map<string, number>();
  for (const i of interactions) if (i.sessionId) asks.set(i.sessionId, (asks.get(i.sessionId) ?? 0) + 1);
  const rank = (s: SessionDTO) => (asks.has(s.id) ? 0 : ACTIVE.has(s.state) ? 1 : 2);
  const byUrgency = (a: SessionDTO, b: SessionDTO) => rank(a) - rank(b) || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
  const shown = sessions.filter((s) => !s.archivedAt).sort(byUrgency);

  const pname = new Map(projects.map((p) => [p.id, p.name]));
  const gname = new Map(groups.map((g) => [g.id, g.name]));
  const byProject = new Map<string, SessionDTO[]>();
  for (const s of shown) {
    const key = pname.has(s.projectId) ? s.projectId : OTHER;
    byProject.set(key, [...(byProject.get(key) ?? []), s]);
  }
  // Sessions are already sorted, so a project's first session is its most urgent: order projects by it.
  const sections = [...byProject.entries()].sort(([, a], [, b]) => byUrgency(a[0]!, b[0]!));

  const card = (s: SessionDTO) => {
    const n = asks.get(s.id) ?? 0;
    return (
      <li key={s.id}>
        <button className={`s-card cut ${n ? 'attn' : ''} ${s.state}`} onClick={() => onOpen(s.id)}>
          <span className="s-title">{s.title || s.id}</span>
          <span className="s-meta">
            <span className={`chip ${s.state}`}>{STATE_LABEL[s.state] ?? s.state}</span>
            {n > 0 && <span className="badge cut">? {n}</span>}
            {!pname.has(s.projectId) && <span className="proj">{projectOf(s.cwd)}</span>}
            <span className="ago">{ago(s.updatedAt)}</span>
          </span>
        </button>
      </li>
    );
  };

  return (
    <>
      <div className="list-head"><h1>Sessions</h1><span>{shown.length}</span></div>
      {!synced && <div className="sync-note">Đang đồng bộ…</div>}
      {shown.length === 0 && <div className="empty">Chưa có session nào đang mở trên Mac.</div>}
      {sections.map(([pid, list]) => {
        const loose = list.filter((s) => !s.groupId || !gname.has(s.groupId));
        const grouped = [...new Set(list.map((s) => s.groupId).filter((g): g is string => !!g && gname.has(g)))]
          .sort((a, b) => gname.get(a)!.localeCompare(gname.get(b)!, undefined, { sensitivity: 'base' }));
        return (
          <section key={pid} className="p-sec">
            <div className="p-head"><span className="p-name">{pid === OTHER ? 'Khác' : pname.get(pid)}</span><span className="p-count">{list.length}</span></div>
            {loose.length > 0 && <ul className="session-list">{loose.map(card)}</ul>}
            {grouped.map((g) => (
              <div key={g} className="g-sec">
                <div className="g-head">{gname.get(g)}</div>
                <ul className="session-list">{list.filter((s) => s.groupId === g).map(card)}</ul>
              </div>
            ))}
          </section>
        );
      })}
    </>
  );
}
