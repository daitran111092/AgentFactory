import { agentKey, projectIdOfSlice, type AgentMap, HUB_ZONE, PROJECT_SLICE, type AgentDTO, type Interaction, type ProjectDTO, type SessionDTO, type Slice, type Unit, type ZoneDTO } from '@af/shared';
import { initialState, type UiState } from '../../src/state/reduce.ts';

/** The UiState fields the fixtures fill in. */
export interface WorldSource {
  projects: Record<string, ProjectDTO>;
  slices: { byId: Record<string, Slice>; byProject: Record<string, string[]> };
  units: Record<string, Unit[]>;
  sessions: Record<string, SessionDTO>;
  agents: AgentMap;
  interactions: Record<string, Interaction>;
  zones: Record<string, ZoneDTO[]>;
}

export const project = (over: Partial<ProjectDTO> = {}): ProjectDTO =>
  ({ id: 'P', root: '/p', name: 'Playground', aidlc: 'v0.8', visible: true, createdAt: '', ...over });

export const hubProject = (over: Partial<ProjectDTO> = {}): ProjectDTO =>
  ({ id: 'K', root: '/k', name: 'ALPHA-Hub', aidlc: 'v1', visible: true, createdAt: '', hubName: null, hubIconVersion: null, hubIdHint: 'ALPHA', hubPrompted: true, operatingModel: 'continuous', ...over });

export const slice = (id: string, over: Partial<Slice> = {}): Slice => ({
  id, localId: id.slice(id.indexOf(':') + 1), projectId: projectIdOfSlice(id), title: id.slice(id.indexOf(':') + 1),
  lifecycle: 'in-progress', lifecycleRaw: 'in-progress', currentStage: 'S3', nextHumanGate: null,
  components: [], branch: null, source: '', hasPendingGate: false, ...over,
});

export const v1slice = (localId: string, over: Partial<Slice> = {}): Slice => slice(`K:${localId}`, {
  kind: localId === PROJECT_SLICE ? 'project' : 'slice', productKey: null, zoneKey: localId === PROJECT_SLICE ? HUB_ZONE : 'sales-core',
  gates: [], currentStage: null, lifecycle: 'unknown', lifecycleRaw: '', title: localId === PROJECT_SLICE ? 'Project' : localId, ...over,
});

export const zone = (key: string, over: Partial<ZoneDTO> = {}): ZoneDTO =>
  ({ id: `K:${key}`, projectId: 'K', key, label: key, rawKeys: [key], ...over });

export const unit = (localId: string, sliceId: string, over: Partial<Unit> = {}): Unit =>
  ({ id: `${sliceId}:${localId}`, sliceId, title: localId, stage: null, status: 'unknown', source: '', ...over });

export const session = (id: string, over: Partial<SessionDTO> = {}): SessionDTO => ({
  id, projectId: 'P', sliceId: null, cwd: '/p', claudeSessionId: null, runner: 'cli', state: 'idle', title: `session ${id}`,
  tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false, createdAt: '2026-09-28T10:00:00Z', updatedAt: 'x', ...over,
});

export const agent = (sessionId: string, ref: AgentDTO['ref'], over: Partial<AgentDTO> = {}): AgentDTO => ({
  sessionId, ref, parentRef: ref === 'main' ? null : 'main', kind: ref === 'main' ? 'main' : 'Explore',
  description: ref === 'main' ? `session ${sessionId}` : `sub ${ref}`, status: 'running', lastTool: null, files: [], updatedAt: 'x', ...over,
});

export const question = (id: string, sessionId: string, text = 'Tea or coffee?', over: Partial<Interaction> = {}): Interaction => ({
  id, projectId: 'P', sessionId, sliceId: null, agentRef: 'main', kind: 'question',
  payload: { kind: 'question', questions: [{ question: text, options: [{ label: 'Tea' }, { label: 'Coffee' }] }], input: {}, toolUseId: null },
  status: 'pending', answer: null, createdAt: '2026-09-28T10:00:00Z', answeredAt: null, ...over,
});

export const gate = (id: string, sliceId: string, over: Partial<Interaction> = {}): Interaction => ({
  id, projectId: projectIdOfSlice(sliceId), sessionId: null, sliceId, agentRef: null, kind: 'gate',
  payload: { kind: 'gate', text: 'Duyệt kế hoạch?', options: ['approve', 'reject'], source: 'x' },
  status: 'pending', answer: null, createdAt: '2026-09-28T09:00:00Z', answeredAt: null, ...over,
});

export interface WorldParts {
  projects?: ProjectDTO[]; slices?: Slice[]; units?: Unit[]; sessions?: SessionDTO[]; agents?: AgentDTO[]; interactions?: Interaction[]; zones?: ZoneDTO[];
}

export function sourceOf(parts: WorldParts): WorldSource {
  const slices = parts.slices ?? [];
  const byProject: Record<string, string[]> = {};
  for (const s of slices) (byProject[s.projectId] ??= []).push(s.id);
  const units: Record<string, Unit[]> = {};
  for (const u of parts.units ?? []) (units[projectIdOfSlice(u.sliceId)] ??= []).push(u);
  const zones: Record<string, ZoneDTO[]> = {};
  for (const z of parts.zones ?? []) (zones[z.projectId] ??= []).push(z);
  return {
    projects: Object.fromEntries((parts.projects ?? [project()]).map((p) => [p.id, p])),
    slices: { byId: Object.fromEntries(slices.map((s) => [s.id, s])), byProject },
    units,
    sessions: Object.fromEntries((parts.sessions ?? []).map((s) => [s.id, s])),
    agents: Object.fromEntries((parts.agents ?? []).map((a) => [agentKey(a.sessionId, a.ref), a])),
    interactions: Object.fromEntries((parts.interactions ?? []).map((i) => [i.id, i])),
    zones,
  };
}

export const uiState = (parts: WorldParts = {}): UiState => ({ ...initialState, ...sourceOf(parts), hydrated: true, connected: true });
