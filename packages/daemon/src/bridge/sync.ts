import type { BridgeSync, CompanionState, SessionDTO } from '@af/shared';
import { redactInteraction } from '@af/shared';
import type { Repo } from '../store/repo.ts';
import type { Broker } from '../interactions/broker.ts';

/** Full state for the relay: non-archived sessions, pending cards (redacted), and every project (id + name only) and
 *  group, so a session started later still finds its section. */
/** Archived sessions per project sent to the phone (newest first): keeps every sync and phone snapshot small. */
export const ARCHIVED_PER_PROJECT = 20;

export function buildBridgeSync(repo: Pick<Repo, 'listSessions' | 'listProjects' | 'listGroups'>, broker: Pick<Broker, 'pending'>,
  companion?: { state(): CompanionState }): BridgeSync {
  return {
    sessions: capArchived(repo.listSessions()),
    interactions: broker.pending().map(redactInteraction),
    projects: repo.listProjects().map((p) => ({ id: p.id, name: p.name })),
    groups: repo.listGroups(),
    ...(companion ? { companion: companion.state() } : {}),
  };
}

function capArchived(all: SessionDTO[]): SessionDTO[] {
  const keep = new Set<string>();
  const byProject = new Map<string, SessionDTO[]>();
  for (const s of all) if (s.archivedAt) byProject.set(s.projectId, [...(byProject.get(s.projectId) ?? []), s]);
  for (const list of byProject.values()) {
    for (const s of list.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')).slice(0, ARCHIVED_PER_PROJECT)) keep.add(s.id);
  }
  return all.filter((s) => !s.archivedAt || keep.has(s.id));
}
