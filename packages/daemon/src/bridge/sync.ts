import type { BridgeSync } from '@af/shared';
import { redactInteraction } from '@af/shared';
import type { Repo } from '../store/repo.ts';
import type { Broker } from '../interactions/broker.ts';

/** Full state for the relay: non-archived sessions, pending cards (redacted), and every project (id + name only) and
 *  group, so a session started later still finds its section. */
export function buildBridgeSync(repo: Pick<Repo, 'listSessions' | 'listProjects' | 'listGroups'>, broker: Pick<Broker, 'pending'>): BridgeSync {
  return {
    sessions: repo.listSessions().filter((s) => !s.archivedAt),
    interactions: broker.pending().map(redactInteraction),
    projects: repo.listProjects().map((p) => ({ id: p.id, name: p.name })),
    groups: repo.listGroups(),
  };
}
