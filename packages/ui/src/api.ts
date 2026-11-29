import type { AccountDTO, FsFilesResult, FsListResult, FsReadResult, FsRootsResult, AppEvent, AppEventBody, AppSettingsDTO, EffortLevel, HistoryEntry, Interaction, InteractionAnswer, PermissionMode, PinnedMessageDTO, ProjectDTO, SessionDTO, SessionSettingsPatch, SessionSettingsResult, StateSnapshot, UserInput } from '@af/shared';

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

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function call<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { authorization: `Bearer ${token ?? ''}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `HTTP ${res.status}`);
  return data as T;
}

export interface CreateSessionReq {
  projectId: string; text: string; images?: UserInput['images']; resumeId?: string; continueFrom?: string; title?: string;
  permissionMode?: PermissionMode; effort?: EffortLevel | null;
}

/** Item shape returned by GET /api/projects/suggested (folders under projectsDir not yet visible).
 *  `hidden` marks a registered project the user hid — adding it again un-hides it. */
export interface SuggestedProject { root: string; name: string; exists: boolean; hidden?: boolean }

export const Api = {
  state: () => call<StateSnapshot>('GET', '/api/state'),
  sessionEvents: (id: string) => call<AppEvent[]>('GET', `/api/sessions/${id}/events`),
  pinMessage: (id: string, seq: number) => call<PinnedMessageDTO[]>('POST', `/api/sessions/${id}/pins`, { seq }),
  unpinMessage: (id: string, seq: number) => call<PinnedMessageDTO[]>('DELETE', `/api/sessions/${id}/pins/${seq}`),
  listProjects: () => call<ProjectDTO[]>('GET', '/api/projects'),
  addProject: (root: string) => call<ProjectDTO>('POST', '/api/projects', { root }),
  patchProject: (id: string, patch: { visible?: boolean; name?: string }) => call<ProjectDTO>('PATCH', `/api/projects/${id}`, patch),
  getSuggested: () => call<SuggestedProject[]>('GET', '/api/projects/suggested'),
  suggestions: () => call<string[]>('GET', '/api/project-suggestions'),
  history: (root?: string) => call<HistoryEntry[]>('GET', `/api/history${root ? `?root=${encodeURIComponent(root)}` : ''}`),
  transcript: (id: string) => call<AppEventBody[]>('GET', `/api/history/${encodeURIComponent(id)}/transcript`),
  createSession: (r: CreateSessionReq) => call<SessionDTO>('POST', '/api/sessions', r),
  send: (id: string, input: UserInput) => call<SessionDTO>('POST', `/api/sessions/${id}/messages`, input),
  interrupt: (id: string) => call<void>('POST', `/api/sessions/${id}/interrupt`),
  close: (id: string) => call<void>('POST', `/api/sessions/${id}/close`),
  patchSession: (id: string, patch: { title?: string; favorite?: boolean; needsReview?: boolean }) => call<SessionDTO>('PATCH', `/api/sessions/${id}`, patch),
  deleteSession: (id: string) => call<void>('DELETE', `/api/sessions/${id}`),
  updateSettings: (id: string, patch: SessionSettingsPatch) => call<SessionSettingsResult>('PATCH', `/api/sessions/${id}/settings`, patch),
  answer: (id: string, answer: InteractionAnswer) => call<Interaction>('POST', `/api/interactions/${id}/answer`, { answer }),
  listAccounts: () => call<AccountDTO[]>('GET', '/api/accounts'),
  createAccount: () => call<AccountDTO>('POST', '/api/accounts'),
  loginAccount: (id: string) => call<void>('POST', `/api/accounts/${id}/login`),
  logoutAccount: (id: string) => call<AccountDTO>('POST', `/api/accounts/${id}/logout`),
  refreshUsage: (id: string) => call<void>('POST', `/api/accounts/${id}/refresh-usage`),
  patchAccount: (id: string, p: { label?: string; move?: 'up' | 'down' }) => call<AccountDTO>('PATCH', `/api/accounts/${id}`, p),
  deleteAccount: (id: string) => call<void>('DELETE', `/api/accounts/${id}`),
  fsRoots: (sessionId: string) => call<FsRootsResult>('GET', `/api/fs/roots?${new URLSearchParams({ session: sessionId })}`),
  fsList: (root: string, path: string) => call<FsListResult>('GET', `/api/fs/list?${new URLSearchParams({ root, path })}`),
  fsRead: (root: string, path: string) => call<FsReadResult>('GET', `/api/fs/read?${new URLSearchParams({ root, path })}`),
  fsFiles: (root: string) => call<FsFilesResult>('GET', `/api/fs/files?${new URLSearchParams({ root })}`),
  patchAppSettings: (p: { activeAccountId?: string; autoSwitch?: boolean }) => call<AppSettingsDTO>('PATCH', '/api/settings', p),
};

export function wsUrl(since: number): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/ws?since=${since}&token=${encodeURIComponent(token ?? '')}`;
}

export function fsWsUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/api/fs/ws?token=${encodeURIComponent(token ?? '')}`;
}
