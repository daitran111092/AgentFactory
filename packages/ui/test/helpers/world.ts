import { agentKey, type AgentDTO, type Interaction, type ProjectDTO, type SessionDTO } from '@af/shared';
import { initialState, type UiState } from '../../src/state/reduce.ts';

export const project = (over: Partial<ProjectDTO> = {}): ProjectDTO =>
  ({ id: 'P', root: '/p', name: 'my-app', visible: true, createdAt: '', ...over });

export const session = (id: string, over: Partial<SessionDTO> = {}): SessionDTO => ({
  id, projectId: 'P', cwd: '/p', claudeSessionId: null, runner: 'cli', state: 'idle', title: `session ${id}`,
  tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, createdAt: '2026-09-28T10:00:00Z', updatedAt: 'x', ...over,
});

export const agent = (sessionId: string, ref: AgentDTO['ref'], over: Partial<AgentDTO> = {}): AgentDTO => ({
  sessionId, ref, parentRef: ref === 'main' ? null : 'main', kind: ref === 'main' ? 'main' : 'Explore',
  description: ref === 'main' ? `session ${sessionId}` : `sub ${ref}`, status: 'running', lastTool: null, files: [], updatedAt: 'x', ...over,
});

export const question = (id: string, sessionId: string, text = 'Tea or coffee?', over: Partial<Interaction> = {}): Interaction => ({
  id, projectId: 'P', sessionId, agentRef: 'main', kind: 'question',
  payload: { kind: 'question', questions: [{ question: text, options: [{ label: 'Tea' }, { label: 'Coffee' }] }], input: {}, toolUseId: null },
  status: 'pending', answer: null, createdAt: '2026-09-28T10:00:00Z', answeredAt: null, ...over,
});

export interface WorldParts { projects?: ProjectDTO[]; sessions?: SessionDTO[]; agents?: AgentDTO[]; interactions?: Interaction[] }

export const uiState = (parts: WorldParts = {}): UiState => ({
  ...initialState, connected: true,
  projects: Object.fromEntries((parts.projects ?? [project()]).map((p) => [p.id, p])),
  sessions: Object.fromEntries((parts.sessions ?? []).map((s) => [s.id, s])),
  agents: Object.fromEntries((parts.agents ?? []).map((a) => [agentKey(a.sessionId, a.ref), a])),
  interactions: Object.fromEntries((parts.interactions ?? []).map((i) => [i.id, i])),
});
