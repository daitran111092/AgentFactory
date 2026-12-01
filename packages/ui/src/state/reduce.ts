import { agentKey, t, applyAgentEvent, projectIdOfSlice, type AccountDTO, type AgentMap, type AgentRef, type AppEvent, type AppEventBody, type AppSettingsDTO, type ClosedTaskDTO, type Interaction, type LimitWindow, type McpLoginState, type McpServerStatus, type PinnedMessageDTO, type ProjectDTO, type SessionDTO, type SessionEnvDTO, type SessionGroupDTO, type SessionLineDTO, type Slice, type SlashCommandDTO, type StateSnapshot, type Unit, type Usage, type ZoneDTO } from '@af/shared';
import { loadAllCleared } from '../line/line-clear.ts';

export type ChatItem =
  /** `queued`: sent while a turn was running; true until that turn's result (live only, never rebuilt from history). */
  | { kind: 'user'; seq: number; text: string; imageCount: number; queued?: boolean }
  | { kind: 'assistant'; seq: number; agentRef: AgentRef; text: string }
  | { kind: 'tool'; seq: number; agentRef: AgentRef; toolUseId: string; name: string; input: Record<string, unknown>; result: { ok: boolean; summary: string } | null }
  /** `at` = when it was first spawned (absent for items rebuilt from bare bodies). */
  | { kind: 'agent'; seq: number; agentRef: AgentRef; parentRef: AgentRef; description: string; agentKind: string; finished: boolean; at?: string }
  /** `at` = when the turn ended (prompt-cache countdown); `apiDurationMs` for output tok/s. */
  | { kind: 'turn'; seq: number; usage: Usage; costUsd: number | null; durationMs: number; isError: boolean; at?: string; apiDurationMs?: number }
  | { kind: 'notice'; seq: number; text: string }
  /** A full-width rule in the transcript, e.g. after `/clear` (the messages above it stay). */
  | { kind: 'divider'; seq: number; text: string };

export const CLEARED_DIVIDER = (): string => t('session.cleared');
export const COMPACTED_DIVIDER = (): string => t('session.compacted');

export interface ChatNode { item: ChatItem; children: ChatNode[] }

/** A transient, dismissable banner — e.g. a gate answer that couldn't be routed to a session.
 *  Lives outside `interactions` on purpose: it must outlive the Interaction it came from (the
 *  daemon resolves the interaction, and the card for it disappears, before routing is known to
 *  have failed — see InteractionCard/task 12b). */
export interface Notice { id: string; text: string }

export interface UiState {
  projects: Record<string, ProjectDTO>;
  sessions: Record<string, SessionDTO>;
  interactions: Record<string, Interaction>;
  slices: { byId: Record<string, Slice>; byProject: Record<string, string[]> };
  items: Record<string, ChatItem[]>;
  itemsSeq: Record<string, number>;
  lastSeq: number;
  connected: boolean;
  /** The daemon rejected our token (it restarted and rotated it); retrying is pointless until a new one is entered. */
  authFailed: boolean;
  pending: Record<string, AppEvent[]>;
  /** Session Line per session (spec 2026-09-30). */
  lines: Record<string, SessionLineDTO>;
  /** Live MCP servers per session (only sessions whose process reported any). */
  mcp: Record<string, McpServerStatus[]>;
  /** Slash commands per live Claude session (only sessions whose process reported them, from `initialize`). */
  commands: Record<string, SlashCommandDTO[]>;
  /** HUD: git state + config counts of each session's cwd (live, from `session.env`). */
  env: Record<string, SessionEnvDTO>;
  /** Live `mcp-remote` login attempts by server url. */
  mcpLogins: Record<string, { state: McpLoginState; error?: string }>;
  /** Pinned messages per session, newest first (only sessions that have any). */
  pins: Record<string, PinnedMessageDTO[]>;
  /** Tasks-tab unit ids the user closed, per session (only sessions that have any). */
  closedTasks: Record<string, string[]>;
  notices: Notice[];
  /** M3: agent projection of every session (not only open chats). */
  agents: AgentMap;
  /** M3: projectId → units. */
  units: Record<string, Unit[]>;
  /** map-v1: projectId → zones. */
  zones: Record<string, ZoneDTO[]>;
  /** projectId → session groups (only projects that have any). */
  groups: Record<string, SessionGroupDTO[]>;
  /** True once the first /api/state snapshot has been applied (map focus validation waits for it). */
  hydrated: boolean;
  /** Delivered roots you cleared from a session's Worktree (🧹): sessionId → root unit ids; mirrored to localStorage. */
  lineCleared: Record<string, string[]>;
  accounts: Record<string, AccountDTO>;
  settings: AppSettingsDTO | null;
}

export const initialState: UiState = {
  projects: {}, sessions: {}, interactions: {}, slices: { byId: {}, byProject: {} },
  items: {}, itemsSeq: {}, lastSeq: 0, connected: false, authFailed: false, pending: {}, lines: {}, mcp: {}, commands: {}, env: {}, mcpLogins: {}, pins: {}, closedTasks: {}, notices: [],
  agents: {}, units: {}, zones: {}, groups: {}, hydrated: false,
  lineCleared: loadAllCleared(),
  accounts: {}, settings: null,
};

/** Wording for the "auto-switched to another account" system notice — worded per limit window
 *  (5h vs weekly), or with no window suffix when the daemon didn't attribute a specific window. */
export function switchNoticeText(b: { fromLabel: string; toLabel: string; window: LimitWindow | null }): string {
  const key = b.window === 'five_hour' ? 'notice.switched5h' : b.window === 'seven_day' ? 'notice.switchedWeek' : 'notice.switched';
  return t(key, { to: b.toLabel, from: b.fromLabel });
}

/** A pinned account unusable at launch: the session ran on the default instead (spec session-controls §5). */
export function fallbackNoticeText(b: { fromLabel: string; toLabel: string; reason: 'limited' | 'logged-out' }): string {
  return t(b.reason === 'limited' ? 'notice.fallbackLimited' : 'notice.fallbackLoggedOut', { from: b.fromLabel, to: b.toLabel });
}

let noticeSeq = 0;

/** Appends a notice with a fresh id (not tied to any AppEvent seq — this is local-only state). */
export function pushNotice(s: UiState, text: string): UiState {
  return { ...s, notices: [...s.notices, { id: `notice-${++noticeSeq}`, text }] };
}

export function dismissNotice(s: UiState, id: string): UiState {
  return { ...s, notices: s.notices.filter((n) => n.id !== id) };
}

const byId = <T extends { id: string }>(xs: T[]) => Object.fromEntries(xs.map((x) => [x.id, x]));

const slicesByProject = (xs: Slice[]): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  for (const sl of xs) (out[sl.projectId] ??= []).push(sl.id);
  return out;
};

const unitsByProject = (xs: Unit[]): Record<string, Unit[]> => {
  const out: Record<string, Unit[]> = {};
  for (const u of xs) (out[projectIdOfSlice(u.sliceId)] ??= []).push(u);
  return out;
};

const closedBySession = (xs: ClosedTaskDTO[]): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  for (const c of xs) (out[c.sessionId] ??= []).push(c.unitId);
  return out;
};

const pinsBySession = (xs: PinnedMessageDTO[]): Record<string, PinnedMessageDTO[]> => {
  const out: Record<string, PinnedMessageDTO[]> = {};
  for (const p of xs) (out[p.sessionId] ??= []).push(p);
  return out;
};

const groupsByProject = (xs: SessionGroupDTO[]): Record<string, SessionGroupDTO[]> => {
  const out: Record<string, SessionGroupDTO[]> = {};
  for (const g of xs) (out[g.projectId] ??= []).push(g);
  return out;
};

const zonesByProject = (xs: ZoneDTO[]): Record<string, ZoneDTO[]> => {
  const out: Record<string, ZoneDTO[]> = {};
  for (const z of xs) (out[z.projectId] ??= []).push(z);
  return out;
};

export function applySnapshot(s: UiState, snap: StateSnapshot): UiState {
  const slices = snap.slices ?? [];
  return {
    ...s,
    projects: byId(snap.projects),
    sessions: byId(snap.sessions),
    interactions: byId(snap.interactions),
    slices: { byId: byId(slices), byProject: slicesByProject(slices) },
    agents: Object.fromEntries((snap.agents ?? []).map((a) => [agentKey(a.sessionId, a.ref), a])),
    units: unitsByProject(snap.units ?? []),
    zones: zonesByProject(snap.zones ?? []),
    groups: groupsByProject(snap.groups ?? []),
    lines: Object.fromEntries((snap.lines ?? []).map((l) => [l.sessionId, l])),
    mcp: snap.mcp ?? {},
    commands: snap.commands ?? {},
    mcpLogins: {},
    pins: pinsBySession(snap.pins ?? []),
    closedTasks: closedBySession(snap.closedTasks ?? []),
    hydrated: true,
    lastSeq: snap.lastSeq,
    accounts: byId(snap.accounts ?? []),
    settings: snap.settings ?? s.settings,
  };
}

/** A message sent while Claude works waits for the running turn: tag it until that turn's result. */
function markQueued(items: ChatItem[], e: AppEvent, running: boolean): ChatItem[] {
  if (e.t === 'message.user' && running) {
    const last = items[items.length - 1];
    return last?.kind === 'user' ? [...items.slice(0, -1), { ...last, queued: true }] : items;
  }
  if (e.t === 'turn.finished' && items.some((i) => i.kind === 'user' && i.queued)) {
    return items.map((i) => (i.kind === 'user' && i.queued ? { ...i, queued: false } : i));
  }
  return items;
}

function applyItem(items: ChatItem[], b: AppEventBody | AppEvent, seq: number): ChatItem[] {
  const at = 'at' in b && typeof b.at === 'string' ? { at: b.at } : {};
  switch (b.t) {
    case 'message.user': return [...items, { kind: 'user', seq, text: b.text, imageCount: b.imageCount }];
    case 'message.assistant': return [...items, { kind: 'assistant', seq, agentRef: b.agentRef, text: b.text }];
    case 'tool.called': return [...items, { kind: 'tool', seq, agentRef: b.agentRef, toolUseId: b.toolUseId, name: b.name, input: b.input, result: null }];
    case 'tool.result': return items.map((i) => (i.kind === 'tool' && i.toolUseId === b.toolUseId ? { ...i, result: { ok: b.ok, summary: b.summary } } : i));
    case 'agent.spawned':
      // A known ref spawned again is that subagent resumed: the same block, running again — never a second head.
      if (items.some((i) => i.kind === 'agent' && i.agentRef === b.agentRef)) return items.map((i) => (i.kind === 'agent' && i.agentRef === b.agentRef ? { ...i, finished: false } : i));
      return [...items, { kind: 'agent', seq, agentRef: b.agentRef, parentRef: b.parentRef, description: b.description, agentKind: b.kind, finished: false, ...at }];
    case 'agent.finished': return items.map((i) => (i.kind === 'agent' && i.agentRef === b.agentRef ? { ...i, finished: true } : i));
    case 'session.compacted': return [...items, { kind: 'divider', seq, text: COMPACTED_DIVIDER() }];
    case 'session.cleared': return [...items, { kind: 'divider', seq, text: CLEARED_DIVIDER() }];
    // The empty result the CLI sends for `/clear` itself: no "Xong lượt" footer under the divider.
    case 'turn.finished':
      if (items.at(-1)?.kind === 'divider' && !b.isError && b.usage.input + b.usage.output === 0) return items;
      return [...items, { kind: 'turn', seq, usage: b.usage, costUsd: b.costUsd, durationMs: b.durationMs, isError: b.isError, ...at,
        ...(b.apiDurationMs ? { apiDurationMs: b.apiDurationMs } : {}) }];
    case 'account.switched': return [...items, { kind: 'notice', seq, text: switchNoticeText(b) }];
    case 'account.expired': return [...items, { kind: 'notice', seq, text: t('notice.accountExpired', { label: b.label }) }];
    case 'account.fallback': return [...items, { kind: 'notice', seq, text: fallbackNoticeText(b) }];
    default: return items;
  }
}

export function itemsFromBodies(bodies: AppEventBody[]): ChatItem[] {
  return bodies.reduce<ChatItem[]>((acc, b, i) => applyItem(acc, b, i + 1), []);
}

export function withItems(s: UiState, sessionId: string, events: AppEvent[]): UiState {
  let items = events.reduce<ChatItem[]>((acc, e) => applyItem(acc, e, e.seq), []);
  let maxSeq = events.reduce((m, e) => Math.max(m, e.seq), 0);

  const pending = s.pending[sessionId] ?? [];
  const applicablePending = pending.filter((e) => e.seq > maxSeq).sort((a, b) => a.seq - b.seq);
  for (const e of applicablePending) {
    items = applyItem(items, e, e.seq);
    maxSeq = Math.max(maxSeq, e.seq);
  }

  const newPending = { ...s.pending };
  delete newPending[sessionId];
  return { ...s, items: { ...s.items, [sessionId]: items }, itemsSeq: { ...s.itemsSeq, [sessionId]: maxSeq }, pending: newPending };
}

export function reduce(s: UiState, e: AppEvent): UiState {
  if (e.seq <= s.lastSeq) return s;
  let next: UiState = { ...s, lastSeq: e.seq };
  const agents = applyAgentEvent(s.agents, e); // every event, whether or not its chat is open (spec §2.1)
  if (agents !== s.agents) next.agents = agents;
  switch (e.t) {
    case 'session.created':
    case 'session.updated':
      next.sessions = { ...s.sessions, [e.session.id]: e.session };
      break;
    case 'session.removed': {
      const { [e.sessionId]: _s, ...restSessions } = s.sessions;
      const { [e.sessionId]: _items, ...restItems } = s.items;
      const { [e.sessionId]: _seq, ...restItemsSeq } = s.itemsSeq;
      const { [e.sessionId]: _pending, ...restPending } = s.pending;
      next.sessions = restSessions;
      next.items = restItems;
      next.itemsSeq = restItemsSeq;
      next.pending = restPending;
      if (s.lines[e.sessionId]) { const { [e.sessionId]: _l, ...restLines } = s.lines; next.lines = restLines; }
      if (s.mcp[e.sessionId]) { const { [e.sessionId]: _m, ...restMcp } = s.mcp; next.mcp = restMcp; }
      if (s.commands[e.sessionId]) { const { [e.sessionId]: _k, ...restCmds } = s.commands; next.commands = restCmds; }
      if (s.env[e.sessionId]) { const { [e.sessionId]: _v, ...restEnv } = s.env; next.env = restEnv; }
      if (s.pins[e.sessionId]) { const { [e.sessionId]: _p, ...restPins } = s.pins; next.pins = restPins; }
      if (s.closedTasks[e.sessionId]) { const { [e.sessionId]: _c, ...restClosed } = s.closedTasks; next.closedTasks = restClosed; }
      const remainingInteractions = Object.entries(s.interactions).filter(([, i]) => i.sessionId !== e.sessionId);
      if (remainingInteractions.length !== Object.keys(s.interactions).length) {
        next.interactions = Object.fromEntries(remainingInteractions);
      }
      break;
    }
    case 'interaction.raised':
      next.interactions = { ...s.interactions, [e.interaction.id]: e.interaction };
      break;
    case 'interaction.resolved': {
      const { [e.interaction.id]: _gone, ...rest } = s.interactions;
      next.interactions = rest;
      break;
    }
    case 'slice.added':
    case 'slice.updated': {
      const sl = e.slice;
      const existing = s.slices.byProject[sl.projectId] ?? [];
      const list = existing.includes(sl.id) ? existing : [...existing, sl.id];
      next.slices = {
        byId: { ...s.slices.byId, [sl.id]: sl },
        byProject: { ...s.slices.byProject, [sl.projectId]: list },
      };
      break;
    }
    case 'slice.removed': {
      const { [e.sliceId]: _gone, ...restById } = s.slices.byId;
      const list = (s.slices.byProject[e.projectId] ?? []).filter((id) => id !== e.sliceId);
      next.slices = { byId: restById, byProject: { ...s.slices.byProject, [e.projectId]: list } };
      break;
    }
    case 'project.updated':
      next.projects = { ...s.projects, [e.project.id]: e.project };
      break;
    case 'units.updated':
      next.units = { ...s.units, [e.projectId]: e.units };
      break;
    case 'groups.updated': {
      const { [e.projectId]: _old, ...rest } = s.groups;
      next.groups = e.groups.length ? { ...rest, [e.projectId]: e.groups } : rest;
      break;
    }
    case 'zones.updated':
      next.zones = { ...s.zones, [e.projectId]: e.zones };
      break;
    case 'account.updated':
      next.accounts = { ...s.accounts, [e.account.id]: e.account };
      break;
    case 'account.removed': {
      const { [e.accountId]: _gone, ...rest } = s.accounts;
      next.accounts = rest;
      break;
    }
    case 'settings.updated':
      next.settings = e.settings;
      break;
    case 'line.updated':
      next.lines = { ...s.lines, [e.line.sessionId]: e.line };
      break;
    case 'session.mcp': {
      const { [e.sessionId]: _old, ...rest } = s.mcp;
      next.mcp = e.servers.length ? { ...rest, [e.sessionId]: e.servers } : rest;
      break;
    }
    case 'session.commands': {
      const { [e.sessionId]: _old, ...rest } = s.commands;
      next.commands = e.commands.length ? { ...rest, [e.sessionId]: e.commands } : rest;
      break;
    }
    case 'session.env':
      next.env = { ...s.env, [e.sessionId]: e.env };
      break;
    case 'mcp.login':
      next.mcpLogins = { ...s.mcpLogins, [e.url]: e.error ? { state: e.state, error: e.error } : { state: e.state } };
      break;
    case 'closed-tasks.updated': {
      const { [e.sessionId]: _old, ...rest } = s.closedTasks;
      next.closedTasks = e.unitIds.length ? { ...rest, [e.sessionId]: e.unitIds } : rest;
      break;
    }
    case 'pins.updated': {
      const { [e.sessionId]: _old, ...rest } = s.pins;
      next.pins = e.pins.length ? { ...rest, [e.sessionId]: e.pins } : rest;
      break;
    }
    case 'line.removed': {
      const { [e.sessionId]: _gone, ...rest } = s.lines;
      next.lines = rest;
      break;
    }
    default: {
      const sid = 'sessionId' in e ? e.sessionId : null;
      if (sid) {
        if (s.items[sid] && e.seq > (s.itemsSeq[sid] ?? 0)) {
          next.items = { ...s.items, [sid]: markQueued(applyItem(s.items[sid], e, e.seq), e, s.sessions[sid]?.state === 'running' || s.sessions[sid]?.state === 'waiting') };
          next.itemsSeq = { ...s.itemsSeq, [sid]: e.seq };
        } else if (!s.items[sid]) {
          const pending = s.pending[sid] ?? [];
          next.pending = { ...s.pending, [sid]: (pending.length < 500 ? [...pending, e] : [...pending.slice(1), e]) };
        }
      }
    }
  }
  return next;
}

export function groupItems(items: ChatItem[]): ChatNode[] {
  const root: ChatNode[] = [];
  const agents = new Map<AgentRef, ChatNode>();
  const containerFor = (ref: AgentRef): ChatNode[] => (ref === 'main' ? root : agents.get(ref)?.children ?? root);
  for (const item of items) {
    const node: ChatNode = { item, children: [] };
    if (item.kind === 'agent') { containerFor(item.parentRef).push(node); agents.set(item.agentRef, node); }
    else if (item.kind === 'user' || item.kind === 'turn' || item.kind === 'notice' || item.kind === 'divider') root.push(node);
    else containerFor(item.agentRef).push(node);
  }
  return root;
}
