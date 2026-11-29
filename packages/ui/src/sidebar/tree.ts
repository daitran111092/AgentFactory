import type { Interaction, ProjectDTO, SessionDTO, SessionGroupDTO, SessionLineDTO } from '@af/shared';
import { isAwaiting } from './rail.ts';

export interface TreeSource {
  projects: Record<string, ProjectDTO>;
  sessions: Record<string, SessionDTO>;
  interactions: Record<string, Interaction>;
  /** Optional: a line awaiting the user (👋) counts as attention. */
  lines?: Record<string, SessionLineDTO>;
  /** Optional: background subagents keep their session's belt running after main's turn ends. */
  agents?: Record<string, { sessionId: string; ref: string; status: string }>;
  /** Optional: projectId → user groups. */
  groups?: Record<string, SessionGroupDTO[]>;
}
export interface GroupItem {
  key: string; group: SessionGroupDTO; sessions: SessionDTO[];
  running: boolean;
  /** A session in it asks you something or awaits you: opens the group. */
  attention: boolean;
}
/** A project's sessions: user groups, then the ungrouped ones, then Archived (each keeps its groupId for the tag). */
export interface SessionGroup { groups: GroupItem[]; direct: SessionDTO[]; archived: SessionDTO[] }
export interface ProjectItem {
  key: string; project: ProjectDTO; label: string; sessions: SessionGroup;
  /** Any session running (or with a background subagent running). */
  running: boolean;
  /** ❓: a session has an open question or is in the waiting state (same cue as the row's "?"). */
  asking: boolean;
  /** 👋: a non-archived session finished on a question to you. Archived sessions don't count. */
  awaiting: boolean;
  /** Sessions carrying a "?" or 👋 (any age): what the project's Clear all dismisses. */
  flagged: string[];
  /** asking || awaiting: keeps the project in "Hoạt động" and opens it. */
  attention: boolean;
  /** Newest session `updatedAt` in the project, null when it has none. */
  lastActivity: string | null;
}

export function askingSessions(src: Pick<TreeSource, 'interactions'>): Set<string> {
  const out = new Set<string>();
  for (const it of Object.values(src.interactions)) if (it.sessionId) out.add(it.sessionId);
  return out;
}

/** The sidebar tree: a flat list of projects, each holding every session of that project. */
export function buildSidebarTree(src: TreeSource, now = Date.now()): ProjectItem[] {
  const asking = askingSessions(src);
  const bg = new Set(Object.values(src.agents ?? {}).filter((a) => a.ref !== 'main' && a.status === 'running').map((a) => a.sessionId));
  // Running (incl. asking you / background subagents) on top, then finished but not Mark Done yet
  // (green dot, In Review 🔍, 👋, error), then Mark Done last. Inside a tier: urgency, favorite, newest.
  const tier = (s: SessionDTO) =>
    asking.has(s.id) || s.state === 'waiting' || s.state === 'running' || bg.has(s.id) ? 2
      : s.needsReview || s.inReview || s.state === 'error' || isAwaiting(src.lines?.[s.id]) ? 1 : 0;
  const rank = (s: SessionDTO) => {
    const urgency = asking.has(s.id) || s.state === 'waiting' ? 2 : s.state === 'error' ? 1 : 0;
    return tier(s) * 100 + urgency * 10 + (s.favorite ? 1 : 0);
  };
  const byRank = (a: SessionDTO, b: SessionDTO) => rank(b) - rank(a) || b.updatedAt.localeCompare(a.updatedAt);
  const isArchived = (s: SessionDTO) => s.archivedAt !== null;
  const all = Object.values(src.sessions);

  const items: ProjectItem[] = [];
  for (const p of Object.values(src.projects)) {
    if (!p.visible) continue;
    const sessions = all.filter((s) => s.projectId === p.id).sort(byRank);
    const projectAsking = sessions.some((s) => s.state === 'waiting' || asking.has(s.id));
    const projectAwaiting = sessions.some((s) => !isArchived(s) && isAwaiting(src.lines?.[s.id]));
    const isRunning = (s: SessionDTO) => s.state === 'running' || bg.has(s.id);
    const isHot = (s: SessionDTO) => s.state === 'waiting' || asking.has(s.id) || isAwaiting(src.lines?.[s.id]);
    const live = sessions.filter((s) => !isArchived(s));
    const groupList = src.groups?.[p.id] ?? [];
    const known = new Set(groupList.map((g) => g.id));
    const groups: GroupItem[] = groupList.map((g) => {
      const inGroup = live.filter((s) => s.groupId === g.id);
      return { key: `group:${g.id}`, group: g, sessions: inGroup, running: inGroup.some(isRunning), attention: inGroup.some(isHot) };
    });
    let lastActivity: string | null = null;
    for (const s of sessions) if (lastActivity === null || Date.parse(s.updatedAt) > Date.parse(lastActivity)) lastActivity = s.updatedAt;
    items.push({
      key: `project:${p.id}`, project: p, label: p.name,
      sessions: {
        groups,
        // A groupId whose group is gone (deleted in another tab) falls back to the project root.
        direct: live.filter((s) => s.groupId === null || !known.has(s.groupId)),
        archived: sessions.filter(isArchived).sort((a, b) => (b.archivedAt ?? '').localeCompare(a.archivedAt ?? '') || b.updatedAt.localeCompare(a.updatedAt)),
      },
      running: sessions.some(isRunning),
      asking: projectAsking,
      awaiting: projectAwaiting,
      flagged: sessions.filter(isHot).map((s) => s.id),
      attention: projectAsking || projectAwaiting,
      lastActivity,
    });
  }
  return items.sort((a, b) => {
    const aa = projectActive(a, now), ab = projectActive(b, now);
    // Active first; alphabetical inside each group so running projects don't swap on every streamed event.
    return aa === ab ? a.label.localeCompare(b.label) : aa ? -1 : 1;
  });
}

/** Local midnight of `now`'s day: "Hoạt động" counts from here. */
export function startOfDay(now: number): number {
  const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime();
}

/**
 * "Hoạt động" vs "Không hoạt động". Running always counts as active. A project the user moved to
 * "Không hoạt động" (project.inactiveAt) stays there until a session shows activity after that instant.
 * Otherwise: waiting on you (❓/👋), or any session activity since local midnight today.
 */
export function projectActive(p: ProjectItem, now: number): boolean {
  if (p.running) return true;
  const last = p.lastActivity ? Date.parse(p.lastActivity) : null;
  const parked = p.project.inactiveAt ? Date.parse(p.project.inactiveAt) : null;
  if (parked !== null && (last === null || last <= parked)) return false;
  if (p.attention) return true;
  return last !== null && last >= startOfDay(now);
}
