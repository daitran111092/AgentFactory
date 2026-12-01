import { t } from './i18n/index.ts';

/** `done`: the user hit Mark Done — process stopped like `suspended`, the next message resumes it. */
export type SessionState = 'new' | 'running' | 'waiting' | 'idle' | 'suspended' | 'error' | 'done';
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

/** A model a new session can start on: `id` goes to the agent CLI, `label` is shown. */
export interface ModelOption { id: string; label: string }
/** Claude models offered when starting a session (`--model`); null = the CLI's own default (user settings). */
export const CLAUDE_MODELS = [
  { id: 'claude-fable-5-2', label: 'Fable 5.2' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
] as const;
/** Any model id a vendor CLI could take — Claude (`opus`, `claude-opus-5-5[1m]`), Codex (`gpt-5.3-codex`),
 *  OpenCode (`provider/model`, `google-vertex/claude-opus-5-5@default`) — never something that reads as a flag. */
export const isModelId = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 128 && /^[a-z0-9][a-z0-9._:/@\-]*(\[1m\])?$/i.test(v);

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

export type OperatingModel = 'continuous' | 'phase-gated';
export interface ProjectDTO {
  id: string; root: string; name: string; aidlc: 'v0.8' | 'v1' | 'none'; visible: boolean; createdAt: string;
  /** v1 only (spec map-v1 §5): user-chosen Hub name; null = not set. */
  hubName?: string | null;
  /** v1 only: mtime-based version of the uploaded Hub icon; null = default diamond. */
  hubIconVersion?: string | null;
  /** v1 only: `ID:` read from project-hub/project.md — prefill for the name dialog. */
  hubIdHint?: string | null;
  /** v1 only: the first-open name dialog was shown (saved or dismissed). */
  hubPrompted?: boolean;
  operatingModel?: OperatingModel | null;
  /** Git branch checked out at `root` (short sha when detached); null = not a git checkout. Live, not persisted. */
  branch?: string | null;
  /** Live, not persisted (spec hub-member-projects): the v1 Hub whose `components/<mount>` resolves to `root`; null = none. */
  memberOf?: { hubId: string; mount: string } | null;
  /** Sidebar: moved to "Không hoạt động" at this instant; null = not moved. Newer session activity overrides it. */
  inactiveAt?: string | null;
  /** Account new/unpinned sessions of this project launch on (while usable); null = the global active account. */
  accountId?: string | null;
}

export interface UsageWindow { used: number; resetsAt: string }            // used = utilization 0..1, resetsAt ISO
export type LimitWindow = 'five_hour' | 'seven_day';
export interface RateLimitInfo { status: string; window: LimitWindow | null; resetsAt: string | null; fiveHour: UsageWindow | null; week: UsageWindow | null }
/** Which coding agent CLI runs a session / owns an account. */
export const VENDORS = ['claude', 'codex', 'opencode'] as const;
export type Vendor = (typeof VENDORS)[number];
export const isVendor = (v: unknown): v is Vendor => typeof v === 'string' && (VENDORS as readonly string[]).includes(v);
export const VENDOR_LABELS: Record<Vendor, string> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };
export interface AccountDTO {
  id: string; vendor: Vendor; label: string; email: string | null; plan: string | null; isDefault: boolean;
  loggedIn: boolean; loginPending: boolean; sortOrder: number;
  fiveHour: UsageWindow | null; week: UsageWindow | null; usageAt: string | null; limitedUntil: string | null;
  /** Last login attempt's failure (e.g. timed out, spec §4.2 step 4); null once a new login starts or succeeds. In-memory only. */
  loginError: string | null;
  /** The login expired (sessions answer "Not logged in") though `claude auth status` still says logged in; persisted, cleared by a successful re-login. */
  authExpired: boolean;
}
/** loginError of an expired account after a re-login nothing could verify (terminal mode, Keychain): the account
 *  is usable again until its next turn proves (clears the flag) or refutes (re-expires) the login. */
export const RELOGIN_CONFIRM_HINT = t('account.reloginHint');
export const awaitsReloginConfirm = (a: Pick<AccountDTO, 'authExpired' | 'loginError'>): boolean =>
  a.authExpired && a.loginError === RELOGIN_CONFIRM_HINT;
export interface AppSettingsDTO {
  activeAccountId: string; autoSwitch: boolean;
  /** Active Codex account; null when no Codex account exists. */
  activeCodexAccountId: string | null;
  /** Vendor a new session runs on unless the request says otherwise. */
  defaultVendor: Vendor;
}

export interface SessionDTO {
  id: string; projectId: string; sliceId: string | null; cwd: string;
  claudeSessionId: string | null; runner: 'cli' | 'sdk'; state: SessionState; title: string;
  tokensIn: number; tokensOut: number; costUsd: number; lastError: string | null;
  permissionMode: ObservedPermissionMode; effort: EffortLevel | null;
  /** Model the session starts (and resumes) with; null / absent = the vendor CLI's default. */
  model?: string | null;
  favorite: boolean;
  /** A turn ended and the user hasn't looked yet (purple dot); cleared by a new message or "Mark Done". */
  needsReview: boolean;
  /** "In Review": the work is finished but waits for verification before Mark Done (green 🔍 instead of the dot).
   *  Kept across turns; cleared by Mark Done or by toggling it off. */
  inReview: boolean;
  /** Which coding agent runs this session. */
  vendor: Vendor;
  accountId: string | null;
  /** The user picked this session's account by hand: launches use it while usable; cleared on a fallback or a limit auto-switch (spec session-controls §5). */
  accountPinned: boolean;
  /** Context-window usage (tokens) of the main agent's last call, and the model's window; null until known. */
  ctxUsed: number | null; ctxWindow: number | null;
  /** The cache part (read + creation) of ctxUsed; null / absent until known. */
  ctxCached?: number | null;
  /** User group inside the project (null = project root). Kept while archived so Unarchive returns it there. */
  groupId: string | null;
  /** Set when the session went to Archived (auto after a business day idle, or by hand); null = not archived. */
  archivedAt: string | null;
  /** Session that spawned this one (spawn feature); null = top-level. */
  parentId: string | null;
  /** The UI follows this child: its Spawn card/activity shows in the parent's view. */
  following: boolean;
  /** Color shared by a parent and its children (family tint); null = none. */
  familyColor: string | null;
  createdAt: string; updatedAt: string;
}

/** A user-made folder of sessions inside one project. */
export interface SessionGroupDTO { id: string; projectId: string; name: string; createdAt: string }

/** One MCP server as the running claude process reports it in `system/init` (the factory bridge is never listed). */
export type McpStatus = 'connected' | 'pending' | 'needs-auth' | 'failed' | (string & {});
export interface McpServerStatus { name: string; status: McpStatus }
/** A slash command the Claude CLI offers in a session (skills, custom/plugin commands, built-ins) — from its
 *  stream-json `initialize` control response. `name` has no leading slash. */
export interface SlashCommandDTO { name: string; description: string; argumentHint?: string; builtin?: boolean }
/** Where a session MCP server is declared: `.mcp.json`, `~/.claude.json` projects[cwd] (local) or its top-level mcpServers (user / global). */
export type McpScope = 'project' | 'local' | 'user';

export interface QuestionOption { label: string; description?: string }
export interface QuestionItem { question: string; header?: string; options: QuestionOption[]; multiSelect?: boolean }

export type InteractionPayload =
  | { kind: 'permission'; toolName: string; input: Record<string, unknown>; toolUseId: string | null }
  | { kind: 'question'; questions: QuestionItem[]; input: Record<string, unknown>; toolUseId: string | null }
  | { kind: 'gate'; text: string; options: string[]; source: string }
  | { kind: 'spawn'; projectId: string; projectName: string; title: string; prompt: string; permissionMode: string }
  | { kind: 'spawn_batch'; rows: SpawnBatchRow[] };

/** One proposed child of a `spawn_batch` card (spec session-split); `permissionMode` = the default the card shows. */
export interface SpawnBatchRow {
  projectId: string; projectName: string; title: string; prompt: string; items: string[]; vendor: Vendor; permissionMode: string;
}
/** Per-row edit in a `spawn_batch` answer; rows the answer omits stay included and unedited. */
export interface SpawnBatchAnswerRow { index: number; include: boolean; prompt?: string; permissionMode?: string }

export type InteractionAnswer =
  | { kind: 'permission'; decision: 'allow' | 'allow_always' | 'deny'; message?: string }
  | { kind: 'question'; answers: Record<string, string> }
  | { kind: 'gate'; choice: string; note?: string }
  | { kind: 'spawn'; decision: 'create' | 'deny'; prompt?: string; permissionMode?: string }
  | { kind: 'spawn_batch'; decision: 'create' | 'deny'; rows: SpawnBatchAnswerRow[] };

export interface Interaction {
  id: string; projectId: string; sessionId: string | null; sliceId: string | null; agentRef: AgentRef | null;
  kind: InteractionPayload['kind']; payload: InteractionPayload;
  status: 'pending' | 'answered' | 'stale'; answer: InteractionAnswer | null;
  createdAt: string; answeredAt: string | null;
}

export interface Usage { input: number; output: number; cacheRead: number; cacheWrite: number }

/** HUD: git state of a session's cwd (null when not a git checkout). `branch` = short sha when detached. */
export interface SessionGitDTO { branch: string; dirty: boolean; ahead: number; behind: number }
/** HUD: how many Claude config items apply in the session's cwd (counted like the claude-hud statusline). */
export interface SessionConfigCountsDTO { claudeMd: number; rules: number; mcps: number; hooks: number }
export interface SessionEnvDTO { git: SessionGitDTO | null; config: SessionConfigCountsDTO }

/** A step the main agent reports through the factory MCP tools (spec reported-line §2). */
export type ReportTool = 'step' | 'tasks' | 'task';

/** Browser login of an `mcp-remote` server (spec mcp-remote-login). */
export type McpLoginState = 'running' | 'ok' | 'failed';
/** One MCP server of a session, for the 🔌 list: `login` rows carry the url + login state, `reconnect` rows neither. */
export interface McpServerDTO { name: string; scope: McpScope; action: 'login' | 'reconnect'; url?: string; state?: McpLoginState | null; error?: string }

export type AppEventBody =
  | { t: 'session.created'; session: SessionDTO }
  | { t: 'session.updated'; session: SessionDTO }
  | { t: 'session.removed'; sessionId: string; projectId: string }
  | { t: 'session.claudeId'; sessionId: string; claudeSessionId: string }
  /** "Mark Done": you looked at the session — whatever it asked before this no longer waits for you (👋 off). */
  | { t: 'session.reviewed'; sessionId: string }
  /** MCP servers of the session's live process; `servers: []` once the process is gone. */
  | { t: 'session.mcp'; sessionId: string; servers: McpServerStatus[] }
  /** Slash commands of the session's live Claude process; `commands: []` once the process is gone. */
  | { t: 'session.commands'; sessionId: string; commands: SlashCommandDTO[] }
  | { t: 'message.user'; sessionId: string; text: string; imageCount: number }
  | { t: 'message.assistant'; sessionId: string; agentRef: AgentRef; text: string }
  | { t: 'tool.called'; sessionId: string; agentRef: AgentRef; toolUseId: string; name: string; input: Record<string, unknown> }
  | { t: 'tool.result'; sessionId: string; agentRef: AgentRef; toolUseId: string; ok: boolean; summary: string }
  | { t: 'agent.spawned'; sessionId: string; agentRef: AgentRef; parentRef: AgentRef; kind: string; description: string }
  | { t: 'agent.finished'; sessionId: string; agentRef: AgentRef }
  | { t: 'turn.finished'; sessionId: string; usage: Usage; costUsd: number | null; durationMs: number; isError: boolean;
      /** Time spent waiting on the model API (excludes tool runs); for output tok/s. */
      apiDurationMs?: number }
  | { t: 'files.touched'; sessionId: string; agentRef: AgentRef; paths: string[] }
  | { t: 'interaction.raised'; interaction: Interaction }
  | { t: 'interaction.resolved'; interaction: Interaction }
  | { t: 'slice.added';     projectId: string; slice: Slice }
  | { t: 'slice.updated';   projectId: string; slice: Slice }
  | { t: 'slice.removed';   projectId: string; sliceId: string }
  | { t: 'project.updated'; project: ProjectDTO }
  | { t: 'units.updated';   projectId: string; units: Unit[] }
  | { t: 'zones.updated';   projectId: string; zones: ZoneDTO[] }
  | { t: 'account.updated'; account: AccountDTO }
  | { t: 'account.removed'; accountId: string }
  | { t: 'settings.updated'; settings: AppSettingsDTO }
  /** Runner-only (never persisted): the manager turns it into ctxUsed/ctxWindow updates. */
  | { t: 'session.context'; sessionId: string; used?: number; window?: number; cached?: number }
  /** Git state + config counts of the session's cwd (HUD); only the latest row per session is kept in the log. */
  | { t: 'session.env'; sessionId: string; env: SessionEnvDTO }
  /** Runner-only (never persisted): the main agent answered with a login-expired message; the manager flags the account. */
  | { t: 'session.authFailed'; sessionId: string }
  /** One chat notice when an account's login is found expired (UI: "Đăng nhập lại"). */
  | { t: 'account.expired'; sessionId: string; accountId: string; label: string }
  | { t: 'session.compacted'; sessionId: string }
  | { t: 'session.cleared'; sessionId: string }
  | { t: 'account.fallback'; sessionId: string; fromLabel: string; toLabel: string; reason: 'limited' | 'logged-out' }
  | { t: 'account.switched'; sessionId: string; fromLabel: string; toLabel: string; window: LimitWindow | null }
  | { t: 'line.updated'; line: SessionLineDTO }
  | { t: 'line.removed'; sessionId: string }
  /** The main agent's own report of its progress (spec reported-line §3); the line is drawn from these when present. */
  | { t: 'line.reported'; sessionId: string; tool: ReportTool; input: Record<string, unknown> }
  /** Full pin list of one session after a pin/unpin (newest first). */
  | { t: 'pins.updated'; sessionId: string; pins: PinnedMessageDTO[] }
  | { t: 'closed-tasks.updated'; sessionId: string; unitIds: string[] }
  /** Full group list of one project after a create / rename / delete. */
  | { t: 'groups.updated'; projectId: string; groups: SessionGroupDTO[] }
  /** An `mcp-remote` login changed state; keyed by server url (shared by every session declaring it). */
  | { t: 'mcp.login'; url: string; state: McpLoginState; error?: string };

/** A chat message the user pinned; `text` is a snapshot so the pin outlives the pruned event. */
/** A Tasks-tab task the user closed (moved into the session's Closed group); unitId is the line unit id. */
export interface ClosedTaskDTO { sessionId: string; unitId: string; closedAt: string }
export interface PinnedMessageDTO { sessionId: string; seq: number; role: 'user' | 'assistant'; text: string; pinnedAt: string }

export type AppEvent = AppEventBody & { seq: number; at: string };

export interface HistoryEntry { claudeSessionId: string; projectRoot: string; title: string; lastAt: string; turns: number; file: string }

// ─── AI-DLC (M2) ───────────────────────────────────────────────────────
export type StageCode =
  | 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6' | 'S7' | 'S8' | 'S9'
  | 'S10' | 'S10b' | 'S11' | 'S12' | 'S13'
  | 'S14' | 'S14a' | 'S14b' | 'S14c'
  | 'S15' | 'S16' | 'S17';

export type StagePhase = 'pre-inception' | 'inception' | 'construction' | 'uat';

export type StageStatus =
  | 'not-started' | 'active' | 'awaiting-gate' | 'done' | 'skipped' | 'unknown';

export type Lifecycle =
  | 'discovery' | 'ready' | 'in-progress' | 'verify' | 'done'
  | 'blocked' | 'cancelled' | 'unknown';

export type WorkItemKind = 'slice' | 'cr' | 'base' | 'hotfix' | 'cutover' | 'data-migration' | 'project';
/** One row of a v1 dossier's "Gates and approvals" table. `open` = no APPR yet. */
export interface DossierGate { name: string; int: string | null; appr: string | null; open: boolean }

export interface Slice {
  id: string;              // `${projectId}:${localId}`
  localId: string;         // giá trị gốc trong file
  projectId: string;
  title: string;
  lifecycle: Lifecycle;
  lifecycleRaw: string;
  currentStage: StageCode | null;
  nextHumanGate: string | null;
  components: string[];
  branch: string | null;
  source: string;          // path tuyệt đối, để trace
  hasPendingGate: boolean; // derived: true nếu có Interaction gate pending
  /** v1 only. */
  kind?: WorkItemKind;
  /** v1 only: `Product:` or the legacy delivery/<product>/ folder; null = none. */
  productKey?: string | null;
  /** v1 only: zone after aliases (daemon-resolved). HUB_ZONE for the synthetic project slice. */
  zoneKey?: string | null;
  /** v1 only. */
  gates?: DossierGate[];
}

export const HUB_ZONE = '~hub';
export const UNZONED = '~unzoned';
export const PROJECT_SLICE = '~project';

export interface ZoneDTO { id: string; projectId: string; key: string; label: string; rawKeys: string[] }

export interface Unit {
  id: string;              // `${sliceId}:${unitLocalId}`
  sliceId: string;
  title: string;
  stage: StageCode | null;
  status: StageStatus;
  source: string;
}

export interface GateSignal {
  sliceId: string;         // `${projectId}:${localId}`
  text: string;
  options: string[];       // mặc định ['approve', 'reject'] nếu adapter không override
  source: string;          // path + optional anchor
}

export function phaseOfStage(code: StageCode): StagePhase {
  if (['S16', 'S17'].includes(code)) return 'uat';
  const n = parseInt(code.slice(1), 10);
  if (Number.isFinite(n) && n >= 10) return 'construction';
  return 'inception';
}

export type LifecycleBand = 'discovery' | 'ready' | 'in-progress' | 'verify';
export const LIFECYCLE_STEPS = ['discovery', 'ready', 'in-progress', 'verify', 'done'] as const;

/** Continuous-lifecycle band of a stage (map-v1 spec §2.2 — Agent Factory's mapping, derived from AI-DLC §7 gates). */
export function lifecycleBandOf(code: StageCode): LifecycleBand {
  if (code === 'S16' || code === 'S17') return 'verify';
  const n = parseInt(code.slice(1), 10);
  if (n >= 10) return 'in-progress';
  if (n === 9) return 'ready';
  return 'discovery';
}

export const hubLabelOf = (p: ProjectDTO): string => p.hubName ?? p.hubIdHint ?? p.name;

// ─── M3: stage order + agent projection ────────────────────────────────
export const STAGE_ORDER: readonly StageCode[] = [
  'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9',
  'S10', 'S10b', 'S11', 'S12', 'S13', 'S14', 'S14a', 'S14b', 'S14c', 'S15',
  'S16', 'S17',
];

/** `${projectId}:${localId}` → projectId (project ids are UUIDs, never contain ':'). */
export function projectIdOfSlice(sliceId: string): string {
  const i = sliceId.indexOf(':');
  return i < 0 ? sliceId : sliceId.slice(0, i);
}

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

/** SDD workflow of one session (spec 2026-09-30 §3): one plan's tasks and where each one is. */
export type WorkflowStation = 'queued' | 'implement' | 'review' | 'fix' | 'done';
export interface WorkflowTask {
  n: number;
  title: string;                // from the plan's `### Task N: <title>`; `Task N` when the plan is missing
  station: WorkflowStation;
  fixRounds: number;
  deferredMinors: number;
  active: boolean;              // an agent is working on it right now
  since: string | null;         // ISO start of the current station when active
  lines: string[];              // the task's ledger lines verbatim, without the "Task N: " prefix
}
export type WorkflowFinal = 'none' | 'review' | 'fix' | 'done';
export interface WorkflowDTO {
  sessionId: string;
  planPath: string | null;
  ledgerDir: string;            // absolute
  title: string;
  mode: 'subagent' | 'inline';
  tasks: WorkflowTask[];        // sorted by n
  final: WorkflowFinal;
  finalActive: boolean;
  recent: string[];             // last 3 Task/Final ledger lines
  complete: boolean;            // ledger dir is gone ⇒ this is the last snapshot
  warning: string | null;
  updatedAt: string;
}

/** Session Line (spec 2026-09-30 session-line §3): every session as a shapez line of work units. */
export type UnitKind = 'idea' | 'spec' | 'plan' | 'task' | 'rocket';
export type LineStation =
  | 'brainstorm' | 'spec' | 'plan' | 'planned'
  | 'queued' | 'implement' | 'review' | 'fix' | 'assemble'
  | 'final' | 'finish' | 'delivered';
export type RocketOutcome = 'merged' | 'pr' | 'released' | 'kept' | 'done';
export type CiState = 'open' | 'pending' | 'success' | 'failure' | 'error' | 'no-ci' | 'closed';
export interface LinePr {
  repo: string; number: number; url: string; base: string | null;
  ci: CiState;
  since: string | null;       // ci started (pending/done) else mergedAt
  finishedAt: string | null;
  buildUrl: string | null;
  desc: string | null;
}
export interface LineUnit {
  id: string;
  kind: UnitKind;
  title: string;
  parentId: string | null;
  rootId: string;
  station: LineStation;
  state: 'waiting' | 'active' | 'done';
  since: string | null;
  tag?: string;
  path?: string;
  lines?: string[];
  fixRounds?: number;
  total?: number;
  doneCount?: number;
  outcome?: RocketOutcome;
  /** Backlog unit: other lines of the same work unit (e.g. the old copy left in Inbox). */
  copies?: { section: string; text: string }[];
  /** Rocket: seqs of the `tool.called` Bash events that opened a PR for it (gh pr create / git push -u); ci-tracker reads them. */
  prSeqs?: number[];
  /** Rocket: PRs of those commands and their CI (ci-tracker, spec ci-status §4). */
  prs?: LinePr[];
}
/** `unitId`: the backlog unit a subagent works on (bound by its description, spec work-units §3). */
export interface LineWorker { ref: string; role: string; description: string; station: LineStation; active?: boolean; unitId?: string }
export interface SessionLineDTO {
  sessionId: string;
  mode: 'superpowers' | 'chat';
  units: LineUnit[];
  workers: LineWorker[];
  asks: { station: LineStation; count: number }[];
  recent: string[];
  warning: string | null;
  /**
   * Nothing runs and the session's last message asks you something (👋, not a ❓ interaction) — any session, any stage:
   * the open unit it waits on (none: the coordinator's station), when (that message) and the asking sentence (≤ 80
   * chars). Absent otherwise.
   */
  awaiting?: LineAwaiting | null;
  updatedAt: string;
}
export interface LineAwaiting { station: LineStation; unitId?: string; since: string; text: string }

export function mainStatusOf(state: SessionState): AgentStatus {
  if (state === 'running' || state === 'waiting') return 'running';
  if (state === 'error') return 'error';
  return 'idle';
}

/**
 * Group agents by the role they play — 'Orchestration' for main, or a role suffixed
 * from the first verb of the Task description ("Implement M2 Task 1" → 'Implementer').
 * Falls back to the subagent kind when the description doesn't match a known verb.
 * The map view uses this to render one slot per role (spec §2.5 revision M3.1) rather
 * than one box per spawn, so N repeated "Implement…" spawns collapse to a single
 * 'Implementer' slot with a task queue instead of fanning out.
 */
export function roleOf(a: AgentDTO): string {
  if (a.ref === 'main') return 'Orchestration';
  // "Re-review Task 12 …" / "Reverify …" play the plain verb's role.
  const first = ((a.description || '').trim().split(/\s+/)[0]?.toLowerCase() ?? '')
    .replace(/^re-?(?=review|verify|implement|fix|test)/, '');
  const verbMap: Record<string, string> = {
    implement: 'Implementer',
    review: 'Reviewer',
    verify: 'Verifier',
    fix: 'Fixer',
    plan: 'Planner',
    explore: 'Explorer',
    debug: 'Debugger',
    refactor: 'Refactorer',
    test: 'Tester',
    document: 'Documenter',
  };
  return verbMap[first] ?? (a.kind && a.kind !== 'subagent' ? a.kind : 'Agent');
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
      const toFinish = s.state !== 'suspended' && s.state !== 'error' && s.state !== 'done'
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

export interface StateSnapshot { projects: ProjectDTO[]; sessions: SessionDTO[]; interactions: Interaction[]; slices?: Slice[]; units?: Unit[]; agents?: AgentDTO[]; zones?: ZoneDTO[]; accounts?: AccountDTO[]; settings?: AppSettingsDTO; lines?: SessionLineDTO[]; pins?: PinnedMessageDTO[]; closedTasks?: ClosedTaskDTO[]; groups?: SessionGroupDTO[]; mcp?: Record<string, McpServerStatus[]>; commands?: Record<string, SlashCommandDTO[]>; lastSeq: number }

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
  if ('line' in b) return b.line.sessionId;
  return null;
}

/** Shape + colour identity of a zone, shared by the sidebar and (later) the map so a zone looks
 *  the same everywhere. FNV-1a 32-bit over the key: low 2 bits pick the shape, the rest the colour. */
export type GlyphShape = 'circle' | 'square' | 'star' | 'windmill';
const GLYPH_SHAPES: readonly GlyphShape[] = ['circle', 'square', 'star', 'windmill'];
export const GLYPH_PALETTE: readonly string[] = ['#F87171', '#4ADE80', '#60A5FA', '#F5C451', '#C084FC', '#22D3EE'];

export function zoneGlyph(key: string): { shape: GlyphShape; color: string } {
  if (key === UNZONED) return { shape: 'circle', color: '#7b89a8' };
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return { shape: GLYPH_SHAPES[h % 4]!, color: GLYPH_PALETTE[(h >>> 2) % GLYPH_PALETTE.length]! };
}

export * from './relay.ts';

export * from './fs.ts';

export * from './i18n/index.ts';
export * from './companion.ts';
