import type { Interaction, ProjectDTO, SessionDTO } from '@af/shared';

export interface TreeSource {
  projects: Record<string, ProjectDTO>;
  sessions: Record<string, SessionDTO>;
  interactions: Record<string, Interaction>;
  /** Optional: background subagents keep their project's belt running after main's turn ends. */
  agents?: Record<string, { sessionId: string; ref: string; status: string }>;
}
export interface SessionGroup { direct: SessionDTO[]; older: SessionDTO[] }
export interface ProjectItem { key: string; project: ProjectDTO; sessions: SessionGroup; running: boolean }
const DAY_MS = 86_400_000;

export function askingSessions(src: Pick<TreeSource, 'interactions'>): Set<string> {
  const out = new Set<string>();
  for (const it of Object.values(src.interactions)) if (it.sessionId) out.add(it.sessionId);
  return out;
}

/** The sidebar list: every visible project with its sessions right under it. */
export function buildSidebarTree(src: TreeSource, now = Date.now()): ProjectItem[] {
  const asking = askingSessions(src);
  // Favorites float above everything; within a tier urgency then recency decide.
  const rank = (s: SessionDTO) => {
    const urgency = asking.has(s.id) || s.state === 'waiting' ? 3 : s.state === 'running' ? 2 : s.state === 'error' ? 1 : 0;
    return (s.favorite ? 10 : 0) + urgency;
  };
  const byRank = (a: SessionDTO, b: SessionDTO) => rank(b) - rank(a) || b.updatedAt.localeCompare(a.updatedAt);
  const isOld = (s: SessionDTO) => s.state === 'suspended' && now - Date.parse(s.updatedAt) > DAY_MS;
  const bg = new Set(Object.values(src.agents ?? {}).filter((a) => a.ref !== 'main' && a.status === 'running').map((a) => a.sessionId));
  const all = Object.values(src.sessions);

  return Object.values(src.projects)
    .filter((p) => p.visible)
    .map((p): ProjectItem => {
      const sessions = all.filter((s) => s.projectId === p.id).sort(byRank);
      return {
        key: `project:${p.id}`, project: p,
        sessions: { direct: sessions.filter((s) => !isOld(s)), older: sessions.filter(isOld) },
        running: sessions.some((s) => s.state === 'running' || bg.has(s.id)),
      };
    })
    .sort((a, b) => a.project.name.localeCompare(b.project.name));
}
