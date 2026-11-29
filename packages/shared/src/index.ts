export type SessionState = 'new' | 'running' | 'waiting' | 'idle' | 'suspended' | 'error';
export type AgentRef = 'main' | `sub:${string}`;

// ─── Session controls: permission mode + effort ────────────────────────
/** The only modes the app offers (spec session-controls §1). bypassPermissions / dontAsk are never accepted (SP1 §11). */
export const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'auto'] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];
/** What a session can actually be in: the CLI may report a mode outside PERMISSION_MODES (e.g. from a user rule);
 *  it is stored verbatim so the UI shows reality (spec §3.3). */
export type ObservedPermissionMode = PermissionMode | (string & {});
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export const isPermissionMode = (v: unknown): v is PermissionMode =>
  typeof v === 'string' && (PERMISSION_MODES as readonly string[]).includes(v);
export const isEffortLevel = (v: unknown): v is EffortLevel =>
  typeof v === 'string' && (EFFORT_LEVELS as readonly string[]).includes(v);

/** Shift+Tab order, like the CLI: default → acceptEdits → plan → auto → default. An unknown mode restarts at default. */
export function nextPermissionMode(m: ObservedPermissionMode): PermissionMode {
  const i = (PERMISSION_MODES as readonly string[]).indexOf(m);
  return PERMISSION_MODES[(i + 1) % PERMISSION_MODES.length];
}

/** Body of PATCH /api/sessions/:id/settings (and the settings part of POST /api/sessions). */
export interface SessionSettingsPatch { permissionMode?: PermissionMode; effort?: EffortLevel | null }
/** `appliesOnRestart`: the change is stored but the running process keeps its old value until the next start (spec §3.2). */
export interface SessionSettingsResult { session: SessionDTO; appliesOnRestart: boolean }

export interface ImageInput { mediaType: string; dataBase64: string }
export interface UserInput { text: string; images?: ImageInput[] }

export interface ProjectDTO {
  id: string; root: string; name: string; visible: boolean; createdAt: string;
  /** Git branch checked out at `root` (short sha when detached); null = not a git checkout. Live, not persisted. */
  branch?: string | null;
}

export interface UsageWindow { used: number; resetsAt: string }            // used = utilization 0..1, resetsAt ISO
export type LimitWindow = 'five_hour' | 'seven_day';
export interface RateLimitInfo { status: string; window: LimitWindow | null; resetsAt: string | null; fiveHour: UsageWindow | null; week: UsageWindow | null }
export interface AccountDTO {
  id: string; label: string; email: string | null; plan: string | null; isDefault: boolean;
  loggedIn: boolean; loginPending: boolean; sortOrder: number;
  fiveHour: UsageWindow | null; week: UsageWindow | null; usageAt: string | null; limitedUntil: string | null;
  /** Last login attempt's failure (e.g. timed out, spec §4.2 step 4); null once a new login starts or succeeds. In-memory only. */
  loginError: string | null;
}
export interface AppSettingsDTO { activeAccountId: string; autoSwitch: boolean }

export interface SessionDTO {
  id: string; projectId: string; cwd: string;
  claudeSessionId: string | null; runner: 'cli' | 'sdk'; state: SessionState; title: string;
  tokensIn: number; tokensOut: number; costUsd: number; lastError: string | null;
  permissionMode: ObservedPermissionMode; effort: EffortLevel | null;
  favorite: boolean;
  /** A turn ended and the user hasn't looked yet (purple dot); cleared by a new message or "Mark Done". */
  needsReview: boolean;
  accountId: string | null;
  createdAt: string; updatedAt: string;
}

/** One MCP server as the running claude process reports it in `system/init` (the factory bridge is never listed). */
export type McpStatus = 'connected' | 'pending' | 'needs-auth' | 'failed' | (string & {});
export interface McpServerStatus { name: string; status: McpStatus }

export interface QuestionOption { label: string; description?: string }
export interface QuestionItem { question: string; header?: string; options: QuestionOption[]; multiSelect?: boolean }

export type InteractionPayload =
  | { kind: 'permission'; toolName: string; input: Record<string, unknown>; toolUseId: string | null }
  | { kind: 'question'; questions: QuestionItem[]; input: Record<string, unknown>; toolUseId: string | null };

export type InteractionAnswer =
  | { kind: 'permission'; decision: 'allow' | 'allow_always' | 'deny'; message?: string }
  | { kind: 'question'; answers: Record<string, string> };

export interface Interaction {
  id: string; projectId: string; sessionId: string | null; agentRef: AgentRef | null;
  kind: InteractionPayload['kind']; payload: InteractionPayload;
  status: 'pending' | 'answered' | 'stale'; answer: InteractionAnswer | null;
  createdAt: string; answeredAt: string | null;
}

export interface Usage { input: number; output: number; cacheRead: number }

export type AppEventBody =
  | { t: 'session.created'; session: SessionDTO }
  | { t: 'session.updated'; session: SessionDTO }
  | { t: 'session.removed'; sessionId: string; projectId: string }
  | { t: 'session.claudeId'; sessionId: string; claudeSessionId: string }
  /** MCP servers of the session's live process; `servers: []` once the process is gone. */
  | { t: 'session.mcp'; sessionId: string; servers: McpServerStatus[] }
  | { t: 'message.user'; sessionId: string; text: string; imageCount: number }
  | { t: 'message.assistant'; sessionId: string; agentRef: AgentRef; text: string }
  | { t: 'tool.called'; sessionId: string; agentRef: AgentRef; toolUseId: string; name: string; input: Record<string, unknown> }
  | { t: 'tool.result'; sessionId: string; agentRef: AgentRef; toolUseId: string; ok: boolean; summary: string }
  | { t: 'agent.spawned'; sessionId: string; agentRef: AgentRef; parentRef: AgentRef; kind: string; description: string }
  | { t: 'agent.finished'; sessionId: string; agentRef: AgentRef }
  | { t: 'turn.finished'; sessionId: string; usage: Usage; costUsd: number | null; durationMs: number; isError: boolean }
  | { t: 'files.touched'; sessionId: string; agentRef: AgentRef; paths: string[] }
  | { t: 'interaction.raised'; interaction: Interaction }
  | { t: 'interaction.resolved'; interaction: Interaction }
  | { t: 'project.updated'; project: ProjectDTO }
  | { t: 'account.updated'; account: AccountDTO }
  | { t: 'account.removed'; accountId: string }
  | { t: 'settings.updated'; settings: AppSettingsDTO }
  | { t: 'account.switched'; sessionId: string; fromLabel: string; toLabel: string; window: LimitWindow | null }
  /** Full pin list of one session after a pin/unpin (newest first). */
  | { t: 'pins.updated'; sessionId: string; pins: PinnedMessageDTO[] };

/** A chat message the user pinned; `text` is a snapshot so the pin outlives the pruned event. */
export interface PinnedMessageDTO { sessionId: string; seq: number; role: 'user' | 'assistant'; text: string; pinnedAt: string }

export type AppEvent = AppEventBody & { seq: number; at: string };

export interface HistoryEntry { claudeSessionId: string; projectRoot: string; title: string; lastAt: string; turns: number; file: string }

export type AgentStatus = 'running' | 'idle' | 'finished' | 'error';
export interface AgentLastTool { toolUseId: string; name: string; summary: string | null; ok: boolean | null }

export interface AgentDTO {
  sessionId: string;
  ref: AgentRef;               // 'main' | 'sub:<toolUseId>'
  parentRef: AgentRef | null;  // null for main
  kind: string;                // 'main' or the subagent_type
  description: string;         // main: session title; sub: Task description
  status: AgentStatus;
  lastTool: AgentLastTool | null;
  files: string[];             // newest first, unique, at most MAX_AGENT_FILES
  updatedAt: string;
}

export type AgentMap = Record<string, AgentDTO>;
export const MAX_AGENT_FILES = 20;
export const agentKey = (sessionId: string, ref: AgentRef): string => `${sessionId}|${ref}`;

export function mainStatusOf(state: SessionState): AgentStatus {
  if (state === 'running' || state === 'waiting') return 'running';
  if (state === 'error') return 'error';
  return 'idle';
}

function blankAgent(sessionId: string, ref: AgentRef, at: string): AgentDTO {
  return ref === 'main'
    ? { sessionId, ref, parentRef: null, kind: 'main', description: '', status: 'running', lastTool: null, files: [], updatedAt: at }
    : { sessionId, ref, parentRef: 'main', kind: 'subagent', description: '', status: 'running', lastTool: null, files: [], updatedAt: at };
}

/**
 * The single source of truth for "which agents exist and what are they doing" (spec M3 §2.1).
 * Pure; used by the daemon's AgentTracker and by the UI reducer for every event.
 * Returns the same reference when the event changes nothing (keeps UI memoisation cheap).
 */
export function applyAgentEvent(agents: AgentMap, e: AppEvent): AgentMap {
  const put = (a: AgentDTO): AgentMap => ({ ...agents, [agentKey(a.sessionId, a.ref)]: a });
  const orBlank = (sid: string, ref: AgentRef): AgentDTO => agents[agentKey(sid, ref)] ?? blankAgent(sid, ref, e.at);
  switch (e.t) {
    case 'session.created':
    case 'session.updated': {
      const s = e.session;
      const key = agentKey(s.id, 'main');
      const prev = agents[key];
      const status = mainStatusOf(s.state);
      const toFinish = s.state !== 'suspended' && s.state !== 'error'
        ? []
        : Object.entries(agents).filter(([, a]) => a.sessionId === s.id && a.ref !== 'main' && a.status === 'running');
      if (prev && prev.description === s.title && prev.status === status && toFinish.length === 0) return agents;
      const next: AgentMap = { ...agents, [key]: { ...(prev ?? blankAgent(s.id, 'main', e.at)), description: s.title, status, updatedAt: e.at } };
      for (const [k, a] of toFinish) next[k] = { ...a, status: 'finished', updatedAt: e.at };
      return next;
    }
    case 'agent.spawned': {
      const prev = agents[agentKey(e.sessionId, e.agentRef)];
      return put({
        sessionId: e.sessionId, ref: e.agentRef, parentRef: e.parentRef, kind: e.kind, description: e.description,
        status: 'running', lastTool: prev?.lastTool ?? null, files: prev?.files ?? [], updatedAt: e.at,
      });
    }
    case 'agent.finished': {
      const a = agents[agentKey(e.sessionId, e.agentRef)];
      if (!a || a.status === 'finished') return agents;
      return put({ ...a, status: 'finished', updatedAt: e.at });
    }
    case 'tool.called': {
      const a = orBlank(e.sessionId, e.agentRef);
      return put({ ...a, lastTool: { toolUseId: e.toolUseId, name: e.name, summary: null, ok: null }, updatedAt: e.at });
    }
    case 'tool.result': {
      const a = agents[agentKey(e.sessionId, e.agentRef)];
      const lt = a?.lastTool;
      if (!a || !lt || lt.toolUseId !== e.toolUseId) return agents;
      return put({ ...a, lastTool: { ...lt, summary: e.summary, ok: e.ok }, updatedAt: e.at });
    }
    case 'files.touched': {
      const a = orBlank(e.sessionId, e.agentRef);
      const files = [...new Set([...[...e.paths].reverse(), ...a.files])].slice(0, MAX_AGENT_FILES);
      return put({ ...a, files, updatedAt: e.at });
    }
    case 'session.removed': {
      const entries = Object.entries(agents).filter(([, a]) => a.sessionId !== e.sessionId);
      if (entries.length === Object.keys(agents).length) return agents;
      return Object.fromEntries(entries);
    }
    default:
      return agents;
  }
}

export interface StateSnapshot { projects: ProjectDTO[]; sessions: SessionDTO[]; interactions: Interaction[]; agents?: AgentDTO[]; accounts?: AccountDTO[]; settings?: AppSettingsDTO; pins?: PinnedMessageDTO[]; mcp?: Record<string, McpServerStatus[]>; lastSeq: number }

export type RunnerEvent =
  | { kind: 'event'; body: AppEventBody }
  /** `system/status` carried a permissionMode (the CLI is the source of truth while running — spec §2). */
  | { kind: 'permissionMode'; mode: string }
  | { kind: 'rateLimit'; info: RateLimitInfo }
  | { kind: 'exit'; code: number | null; signal: string | null; stderrTail: string[] };

/** sessionId an event belongs to, or null for global events. */
export function sessionIdOf(b: AppEventBody): string | null {
  if ('sessionId' in b) return b.sessionId;
  if ('session' in b) return b.session.id;
  if ('interaction' in b) return b.interaction.sessionId;
  return null;
}

export * from './fs.ts';
