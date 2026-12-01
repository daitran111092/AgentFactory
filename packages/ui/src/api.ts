import type { ModelOption, AccountDTO, FsFilesResult, FsListResult, FsReadResult, FsWriteResult, FsRootsResult, AppEvent, AppEventBody, AppSettingsDTO, EffortLevel, HistoryEntry, Interaction, InteractionAnswer, McpLoginState, McpServerDTO, PermissionMode, PinnedMessageDTO, ProjectDTO, SessionDTO, SessionGroupDTO, SessionSettingsPatch, SessionLineDTO, SessionEnvDTO, SessionSettingsResult, SlashCommandDTO, StateSnapshot, UserInput, Vendor } from '@af/shared';

const TOKEN_KEY = 'af_token';
let token: string | null = null;

export function initToken(): string | null {
  try {
    const u = new URL(location.href);
    const t = u.searchParams.get('token');
    if (t) {
      localStorage.setItem(TOKEN_KEY, t);
      u.searchParams.delete('token');
      history.replaceState(null, '', u.toString());
    }
    token = localStorage.getItem(TOKEN_KEY);
  } catch {
    token = new URL(location.href).searchParams.get('token');
  }
  return token;
}

/** Extracts the token from a pasted link (…?token=X, even inside a log line) or a bare token. */
export function tokenFromInput(raw: string): string | null {
  const s = raw.trim();
  const m = s.match(/[?&]token=([^&#\s]+)/);
  if (m) return decodeURIComponent(m[1]);
  return /^[A-Za-z0-9_-]+$/.test(s) ? s : null;
}

/** Stores a new token in the same place initToken() reads it from. */
export function setToken(t: string): void {
  token = t;
  try { localStorage.setItem(TOKEN_KEY, t); } catch { /* storage unavailable: keep it in memory */ }
}

/** Per-tab presence id (docs/ui-presence.md): tags POST /api/presence and the /ws socket so the daemon can tell tabs apart. */
export const clientId: string = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID() : `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

export interface PresenceReport { clientId: string; sessionId: string | null; focused: boolean }

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: Record<string, any>) { super(message); }
}

/** Thrown by Api.writeFile on 409: the file changed on disk since it was read (`mtimeMs` = current disk mtime). */
export class ConflictError extends Error {
  constructor(public mtimeMs: number) { super('conflict'); this.name = 'ConflictError'; }
}

async function call<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { authorization: `Bearer ${token ?? ''}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `HTTP ${res.status}`, data);
  return data as T;
}

export interface CreateSessionReq {
  projectId: string; text: string; images?: UserInput['images']; resumeId?: string; continueFrom?: string; title?: string; sliceId?: string | null;
  permissionMode?: PermissionMode; effort?: EffortLevel | null; vendor?: Vendor;
  /** Model id for the vendor's CLI; null / omitted = its default. */
  model?: string | null;
}

/** Item shape returned by GET /api/projects/suggested (folders under projectsDir not yet visible).
 *  `hidden` marks a registered project the user hid — adding it again un-hides it. */
export interface SuggestedProject { root: string; name: string; aidlc: 'v0.8' | 'v1' | 'none'; exists: boolean; hidden?: boolean }

export const Api = {
  /** Models a new session of `vendor` can start on (Codex / OpenCode: asked from their CLI). */
  models: (vendor: Vendor) => call<{ models: ModelOption[] }>('GET', `/api/models/${vendor}`).then((r) => r.models),
  state: () => call<StateSnapshot>('GET', '/api/state'),
  /** keepalive: survives the page unloading (pagehide). */
  presence: async (p: PresenceReport, keepalive = false): Promise<void> => {
    await fetch('/api/presence', {
      method: 'POST', keepalive, body: JSON.stringify(p),
      headers: { authorization: `Bearer ${token ?? ''}`, 'content-type': 'application/json' },
    });
  },
  sessionEvents: (id: string) => call<AppEvent[]>('GET', `/api/sessions/${id}/events`),
  sessionLine: (id: string) => call<SessionLineDTO>('GET', `/api/sessions/${id}/line`),
  sessionEnv: (id: string) => call<SessionEnvDTO>('GET', `/api/sessions/${id}/env`),
  confirmUnit: (id: string, unitId: string) => call<SessionLineDTO>('POST', `/api/sessions/${id}/line/confirm`, { unitId }),
  pinMessage: (id: string, seq: number) => call<PinnedMessageDTO[]>('POST', `/api/sessions/${id}/pins`, { seq }),
  setTasksClosed: (id: string, unitIds: string[], closed: boolean) => call<string[]>('POST', `/api/sessions/${id}/closed-tasks`, { unitIds, closed }),
  unpinMessage: (id: string, seq: number) => call<PinnedMessageDTO[]>('DELETE', `/api/sessions/${id}/pins/${seq}`),
  listProjects: () => call<ProjectDTO[]>('GET', '/api/projects'),
  /** Opens the native Finder chooser on the daemon's Mac; `root` is null when cancelled. */
  pickFolder: () => call<{ root: string | null }>('POST', '/api/projects/pick-folder'),
  addProject: (root: string) => call<ProjectDTO>('POST', '/api/projects', { root }),
  patchProject: (id: string, patch: { visible?: boolean; name?: string; hubName?: string | null; hubPrompted?: true; inactive?: boolean; accountId?: string | null }) => call<ProjectDTO>('PATCH', `/api/projects/${id}`, patch),
  getSuggested: () => call<SuggestedProject[]>('GET', '/api/projects/suggested'),
  suggestions: () => call<string[]>('GET', '/api/project-suggestions'),
  history: (root?: string) => call<HistoryEntry[]>('GET', `/api/history${root ? `?root=${encodeURIComponent(root)}` : ''}`),
  transcript: (id: string) => call<AppEventBody[]>('GET', `/api/history/${encodeURIComponent(id)}/transcript`),
  createSession: (r: CreateSessionReq) => call<SessionDTO>('POST', '/api/sessions', r),
  send: (id: string, input: UserInput) => call<SessionDTO>('POST', `/api/sessions/${id}/messages`, input),
  /** `/clear`: resets the Claude context (409 while the session is busy). */
  clearSession: (id: string) => call<SessionDTO>('POST', `/api/sessions/${id}/clear`),
  interrupt: (id: string) => call<void>('POST', `/api/sessions/${id}/interrupt`),
  close: (id: string) => call<void>('POST', `/api/sessions/${id}/close`),
  /** Mark Done: stops the process, state → done (409 while running). */
  markDone: (id: string) => call<SessionDTO>('POST', `/api/sessions/${id}/done`),
  patchSession: (id: string, patch: { title?: string; favorite?: boolean; needsReview?: boolean; inReview?: boolean; groupId?: string | null; archived?: boolean }) => call<SessionDTO>('PATCH', `/api/sessions/${id}`, patch),
  /** Follow / unfollow a spawned child session (400 when it has no parent). */
  setFollowing: (id: string, following: boolean) => call<SessionDTO>('PATCH', `/api/sessions/${id}`, { following }),
  createGroup: (projectId: string, name: string) => call<SessionGroupDTO>('POST', `/api/projects/${projectId}/groups`, { name }),
  renameGroup: (id: string, name: string) => call<SessionGroupDTO>('PATCH', `/api/groups/${id}`, { name }),
  deleteGroup: (id: string) => call<void>('DELETE', `/api/groups/${id}`),
  /** Sidebar Clear: drops the session's open questions and its 👋. */
  dismissSession: (id: string) => call<void>('POST', `/api/sessions/${id}/dismiss`),
  deleteSession: (id: string) => call<void>('DELETE', `/api/sessions/${id}`),
  setSessionAccount: (id: string, accountId: string) => call<SessionDTO>('POST', `/api/sessions/${id}/account`, { accountId }),
  updateSettings: (id: string, patch: SessionSettingsPatch) => call<SessionSettingsResult>('PATCH', `/api/sessions/${id}/settings`, patch),
  answer: (id: string, answer: InteractionAnswer) => call<AnswerResult>('POST', `/api/interactions/${id}/answer`, { answer }),
  listAccounts: () => call<AccountDTO[]>('GET', '/api/accounts'),
  createAccount: (vendor: Vendor = 'claude') => call<AccountDTO>('POST', '/api/accounts', { vendor }),
  loginAccount: (id: string) => call<void>('POST', `/api/accounts/${id}/login`),
  logoutAccount: (id: string) => call<AccountDTO>('POST', `/api/accounts/${id}/logout`),
  refreshUsage: (id: string) => call<void>('POST', `/api/accounts/${id}/refresh-usage`),
  patchAccount: (id: string, p: { label?: string; move?: 'up' | 'down' }) => call<AccountDTO>('PATCH', `/api/accounts/${id}`, p),
  deleteAccount: (id: string) => call<void>('DELETE', `/api/accounts/${id}`),
  fsRoots: (sessionId: string) => call<FsRootsResult>('GET', `/api/fs/roots?${new URLSearchParams({ session: sessionId })}`),
  fsList: (root: string, path: string) => call<FsListResult>('GET', `/api/fs/list?${new URLSearchParams({ root, path })}`),
  fsRead: (root: string, path: string) => call<FsReadResult>('GET', `/api/fs/read?${new URLSearchParams({ root, path })}`),
  writeFile: async (root: string, path: string, content: string, baseMtimeMs: number | null): Promise<FsWriteResult> => {
    try { return await call<FsWriteResult>('PUT', '/api/fs/write', { root, path, content, baseMtimeMs }); }
    catch (e) {
      if (e instanceof ApiError && e.status === 409 && typeof e.body?.mtimeMs === 'number') throw new ConflictError(e.body.mtimeMs);
      throw e;
    }
  },
  fsFiles: (root: string) => call<FsFilesResult>('GET', `/api/fs/files?${new URLSearchParams({ root })}`),
  /** Slash commands for a project's new/empty composer (cached per cwd, else a ≤15 s claude probe). */
  projectCommands: (projectId: string) => call<{ commands: SlashCommandDTO[] }>('GET', `/api/projects/${projectId}/commands`),
  mcpServers: (sessionId: string) => call<McpServerDTO[]>('GET', `/api/sessions/${sessionId}/mcp`),
  mcpLogin: (sessionId: string, name: string) => call<{ state: McpLoginState }>('POST', `/api/sessions/${sessionId}/mcp/${encodeURIComponent(name)}/login`),
  mcpReconnect: (sessionId: string, name: string) => call<{ suspended: string[] }>('POST', `/api/sessions/${sessionId}/mcp/${encodeURIComponent(name)}/reconnect`),
  patchAppSettings: (p: { activeAccountId?: string; activeCodexAccountId?: string; defaultVendor?: Vendor; autoSwitch?: boolean }) => call<AppSettingsDTO>('PATCH', '/api/settings', p),
};

/**
 * A gate answer additionally routes its choice/note to the slice's session (spec 5.2 step
 * 3): `routedSessionId` is the session that received it. `routeError` is set instead when
 * routing failed (the interaction is still answered — see task 12b). Deliberately a distinct
 * field from `Interaction.sessionId` (the interaction's own originating session, unrelated to
 * routing) rather than overwriting it.
 */
export type AnswerResult = Interaction & { routedSessionId?: string; routeError?: string };

export function wsUrl(since: number): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/ws?since=${since}&token=${encodeURIComponent(token ?? '')}&client=${encodeURIComponent(clientId)}`;
}

export function terminalWsUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/api/terminal/ws?token=${encodeURIComponent(token ?? '')}`;
}

export function fsWsUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/api/fs/ws?token=${encodeURIComponent(token ?? '')}`;
}
