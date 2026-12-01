import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, type Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { isAbsolute, resolve, join, dirname } from 'node:path';
import type { ImageInput, InteractionAnswer, ModelOption, PinnedMessageDTO, SessionEnvDTO, SpawnBatchAnswerRow, StateSnapshot, UserInput, Vendor } from '@af/shared';
import { EFFORT_LEVELS, PERMISSION_MODES, isEffortLevel, isModelId, isPermissionMode, isVendor, type SessionSettingsPatch } from '@af/shared';
import type { Config } from '../config.ts';
import type { Repo, SessionPatch } from '../store/repo.ts';
import type { EventBus } from '../events/bus.ts';
import type { Broker } from '../interactions/broker.ts';
import type { SessionManager } from '../sessions/manager.ts';
import type { PermissionService, PermissionRequest } from '../interactions/permission.ts';
import type { WorldModel } from '../world/model.ts';
import type { WatcherPool } from '../watch/watcher.ts';
import type { AgentTracker } from '../agents/tracker.ts';
import type { LineTracker } from '../workflow/line-tracker.ts';
import type { AccountService } from '../accounts/service.ts';
import type { UsagePoller } from '../accounts/probe.ts';
import { registerAccountRoutes } from './accountRoutes.ts';
import { registerMcpRoutes } from './mcpRoutes.ts';
import type { McpLoginService } from '../mcp/login.ts';
import { registerFsRoutes } from './fsRoutes.ts';
import { registerCompanionRoutes } from './companion-routes.ts';
import type { CompanionStore } from '../companion/store.ts';
import { openTerminalSocket } from './terminal.ts';
import { routeGateAnswer } from '../interactions/gateRouter.ts';
import { scanHistory, readTranscript, projectSuggestions, buildContinuationPrompt } from '../history/reader.ts';
import { detectVersion } from '../adapters/registry.ts';
import { makeGuard, checkAccess } from '../security.ts';
import { AppError, bad, obj } from '../util/errors.ts';
import { ReportService } from '../workflow/report.ts';
import { validateIcon, ICON_TYPES, type IconExt } from '../hub/icon.ts';
import { pickFolder } from '../fs/pickFolder.ts';
import { PresenceService } from '../presence/service.ts';
import { SpawnService, type SpawnBatchRequest } from '../sessions/spawn.ts';
import { readEnv } from '../watch/sessionEnv.ts';

/** GET /api/projects/suggested item. `hidden` marks a registered-but-hidden project (re-add un-hides). */
interface SuggestedProjectDTO { root: string; name: string; aidlc: 'v0.8' | 'v1' | 'none'; exists: boolean; hidden?: boolean }

export interface ServerDeps {
  cfg: Config; token: string; repo: Repo; bus: EventBus; broker: Broker; sessions: SessionManager; permissions: PermissionService;
  // Required since Task 7: every /api/projects* route below reads from these.
  world: WorldModel; watcherPool: WatcherPool;
  /** M3: agent projection for the map. Optional so older test bootstraps keep working (they get `agents: []`). */
  agents?: AgentTracker;
  /** Session Line (spec 2026-09-30 session-line). */
  lines?: LineTracker;
  /** Multi-account (spec accounts). Optional so older test bootstraps keep working. */
  accounts?: AccountService; poller?: UsagePoller;
  /** Models offered on the New-session screen per vendor (GET /api/models/:vendor). */
  models?: { list(vendor: Vendor): Promise<ModelOption[]> };
  /** Native folder chooser for "+ Thư mục". Injected in tests; defaults to the macOS osascript one. */
  pickFolder?: () => Promise<string | null>;
  /** `mcp-remote` browser logins (the per-session mcp routes). */
  mcpLogins?: McpLoginService;
  /** UI presence (docs/ui-presence.md). Defaults to one writing app_settings.ui_presence via repo. */
  presence?: PresenceService;
  /** Ignition Companion state; routes are registered only when given. */
  companion?: CompanionStore;
  /** HUD env of a cwd (git + config counts); defaults to readEnv. Injected in tests. */
  readEnv?: (cwd: string) => Promise<SessionEnvDTO>;
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export function parsePresence(body: unknown): { clientId: string; sessionId: string | null; focused: boolean } {
  const b = obj(body);
  if (typeof b.clientId !== 'string' || !b.clientId || b.clientId.length > 128) throw bad('clientId must be a non-empty string (max 128)');
  if (b.sessionId !== null && (typeof b.sessionId !== 'string' || !b.sessionId || b.sessionId.length > 256)) throw bad('sessionId must be a non-empty string (max 256) or null');
  if (typeof b.focused !== 'boolean') throw bad('focused must be a boolean');
  return { clientId: b.clientId, sessionId: b.sessionId, focused: b.focused };
}

const str = (v: unknown, name: string): string => { if (typeof v !== 'string') throw bad(`${name} must be a string`); return v; };

function parseInput(body: Record<string, any>): UserInput {
  if (body.text !== undefined && typeof body.text !== 'string') throw bad('text must be a string');
  const text = typeof body.text === 'string' ? body.text : '';
  let images: ImageInput[] | undefined;
  if (body.images !== undefined) {
    if (!Array.isArray(body.images) || body.images.length > 5) throw bad('images must be an array of at most 5 items');
    images = body.images.map((i: any) => {
      if (!IMAGE_TYPES.has(i?.mediaType)) throw bad('Unsupported image type');
      if (typeof i.dataBase64 !== 'string' || i.dataBase64.length > 7_000_000) throw bad('Image too large (max ~5 MB)');
      return { mediaType: i.mediaType, dataBase64: i.dataBase64 };
    });
  }
  return { text, images };
}

export function parseAnswer(a: unknown): InteractionAnswer {
  const o = obj(a);
  if (o.kind === 'permission' && ['allow', 'allow_always', 'deny'].includes(o.decision)) {
    return { kind: 'permission', decision: o.decision, message: typeof o.message === 'string' ? o.message : undefined };
  }
  if (o.kind === 'question' && o.answers && typeof o.answers === 'object' && !Array.isArray(o.answers) && Object.values(o.answers).every((v) => typeof v === 'string')) {
    return { kind: 'question', answers: o.answers };
  }
  if (o.kind === 'gate' && typeof o.choice === 'string') return { kind: 'gate', choice: o.choice, note: typeof o.note === 'string' ? o.note : undefined };
  if (o.kind === 'spawn' && (o.decision === 'create' || o.decision === 'deny')
    && (o.prompt === undefined || typeof o.prompt === 'string') && (o.permissionMode === undefined || isPermissionMode(o.permissionMode))) {
    return { kind: 'spawn', decision: o.decision, prompt: o.prompt, permissionMode: o.permissionMode };
  }
  if (o.kind === 'spawn_batch' && (o.decision === 'create' || o.decision === 'deny') && (o.rows === undefined || Array.isArray(o.rows))) {
    const rows = ((o.rows ?? []) as unknown[]).map((v): SpawnBatchAnswerRow => {
      const r = obj(v);
      if (!Number.isInteger(r.index) || typeof r.include !== 'boolean') throw bad('Invalid answer');
      return {
        index: r.index, include: r.include,
        ...(typeof r.prompt === 'string' ? { prompt: r.prompt } : {}),
        ...(isPermissionMode(r.permissionMode) ? { permissionMode: r.permissionMode } : {}),
      };
    });
    return { kind: 'spawn_batch', decision: o.decision, rows };
  }
  throw bad('Invalid answer');
}

/** Settings part of POST /api/sessions and body of PATCH /api/sessions/:id/settings (spec §3.2).
 *  Only the four app modes pass — bypassPermissions / dontAsk are refused like any junk (SP1 §11). */
export function parseSettingsPatch(body: unknown): SessionSettingsPatch {
  const b = obj(body);
  const out: SessionSettingsPatch = {};
  if (b.permissionMode !== undefined) {
    if (!isPermissionMode(b.permissionMode)) throw bad(`permissionMode must be one of ${PERMISSION_MODES.join(', ')}`);
    out.permissionMode = b.permissionMode;
  }
  if (b.effort !== undefined) {
    if (b.effort !== null && !isEffortLevel(b.effort)) throw bad(`effort must be null or one of ${EFFORT_LEVELS.join(', ')}`);
    out.effort = b.effort;
  }
  return out;
}

export async function buildServer(d: ServerDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 40 * 1024 * 1024 });
  const guard = makeGuard(d.cfg.port, [...d.cfg.devOrigins, ...d.cfg.publicOrigins], d.token);

  app.addHook('onRequest', async (req, reply) => {
    // Classify by the MATCHED route (req.routeOptions.url), not the raw,
    // possibly percent-encoded req.url: find-my-way decodes the path before
    // routing (e.g. `/%61pi/state` -> `/api/state`), so a prefix check against
    // the raw URL can be bypassed while the real handler still runs with no
    // token check at all. routeOptions.url is undefined for a 404 (no route
    // matched), which is treated as "not protected" below.
    const route = req.routeOptions.url;
    // Browser WebSocket cannot set headers, so queryToken is honored only for WS routes;
    // listed explicitly rather than guessed from the path so a stray `/api/*/ws` route
    // cannot silently opt into query-token auth.
    const isWs = route === '/ws' || route === '/api/terminal/ws' || route === '/api/fs/ws';
    const protectedRoute = !!route && (route.startsWith('/api/') || route.startsWith('/internal/') || isWs);
    const q = obj(req.query);
    const status = checkAccess(guard, {
      host: req.headers.host, origin: req.headers.origin as string | undefined,
      authorization: req.headers.authorization, queryToken: typeof q.token === 'string' ? q.token : undefined,
    }, isWs);
    if (protectedRoute) {
      if (status !== 200) {
        // A rejected /ws upgrade never goes through the normal HTTP keep-alive
        // teardown: @fastify/websocket intercepts the raw 'upgrade' event and
        // hands routing a manually-assigned ServerResponse, so Node's usual
        // "close the socket once the response finishes" bookkeeping never
        // fires. Without this, the raw socket is left open (readable/writable)
        // after we reply, and it blocks app.close() forever. Destroy it
        // ourselves once the rejection response has been flushed.
        if (isWs) reply.raw.once('finish', () => req.raw.socket?.destroy());
        return reply.code(status).send({ error: status === 401 ? 'Unauthorized' : 'Forbidden' });
      }
    } else if (status === 403) {
      return reply.code(403).send({ error: 'Forbidden' });
    }
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof AppError) return reply.code(err.status).send({ error: err.message, ...err.extra });
    if ((err as any).statusCode && (err as any).statusCode < 500) return reply.code((err as any).statusCode).send({ error: (err as any).message });
    console.error('[http]', err);
    return reply.code(500).send({ error: 'Internal error' });
  });

  await app.register(websocket);

  const presence = d.presence ?? new PresenceService({ write: (v) => d.repo.setAppSetting('ui_presence', v) });
  app.post('/api/presence', async (req, reply) => {
    const p = parsePresence(req.body);
    presence.report(p.clientId, p.sessionId, p.focused);
    return reply.code(204).send();
  });

  app.get('/api/state', async (): Promise<StateSnapshot> => ({
    projects: d.repo.listProjects(), sessions: d.repo.listSessions(), interactions: d.broker.pending(),
    slices: d.repo.getAllSlices(), units: d.world.getAllUnits(), zones: d.world.getAllZones(), agents: d.agents?.list() ?? [], lines: d.lines?.list() ?? [], pins: d.repo.listAllPins(), closedTasks: d.repo.listAllClosedTasks(), groups: d.repo.listGroups(), mcp: d.sessions.mcpStatus(), commands: d.sessions.commandsStatus(),
    ...(d.accounts ? { accounts: d.accounts.list(), settings: d.accounts.settings() } : {}),
    lastSeq: d.bus.lastSeq(),
  }));

  app.get('/api/sessions/:id/events', async (req: FastifyRequest<{ Params: { id: string } }>) => {
    if (!d.repo.getSession(req.params.id)) throw new AppError(404, 'Session not found');
    return d.repo.eventsForSession(req.params.id, { excludeTypes: ['line.updated', 'line.removed', 'pins.updated', 'closed-tasks.updated', 'line.reported', 'session.env'] });
  });

  // HUD: git state + Claude config counts of the session's cwd, computed fresh (live updates come as `session.env`).
  app.get('/api/sessions/:id/env', async (req: FastifyRequest<{ Params: { id: string } }>): Promise<SessionEnvDTO> => {
    const s = d.repo.getSession(req.params.id);
    if (!s) throw new AppError(404, 'Session not found');
    return (d.readEnv ?? readEnv)(s.cwd);
  });

  app.get('/api/sessions/:id/line', async (req: FastifyRequest<{ Params: { id: string } }>) => {
    if (!d.repo.getSession(req.params.id)) throw new AppError(404, 'Session not found');
    const l = d.lines?.ensure(req.params.id);
    if (!l) throw new AppError(404, 'Line not found');
    return l;
  });

  // Confirm a delivered rocket: backlog items move to .backlogs/archive, others are recorded; returns the new line.
  app.post('/api/sessions/:id/line/confirm', async (req: FastifyRequest<{ Params: { id: string } }>) => {
    const unitId = obj(req.body).unitId;
    if (typeof unitId !== 'string' || !unitId) throw bad('unitId must be a non-empty string');
    if (!d.repo.getSession(req.params.id)) throw new AppError(404, 'Session not found');
    if (!d.lines) throw new AppError(404, 'Line not found');
    d.lines.confirm(req.params.id, unitId);
    return d.lines.ensure(req.params.id);
  });

  // Pinned messages: the text is taken from the stored event, not the request.
  const publishPins = (sessionId: string): PinnedMessageDTO[] => {
    const pins = d.repo.listPins(sessionId);
    const ev = d.bus.publish({ t: 'pins.updated', sessionId, pins });
    d.repo.prunePinEvents(sessionId, ev.seq);
    return pins;
  };

  app.post('/api/sessions/:id/pins', async (req: FastifyRequest<{ Params: { id: string } }>) => {
    const seq = obj(req.body).seq;
    if (!Number.isInteger(seq)) throw bad('seq must be an integer');
    if (!d.repo.getSession(req.params.id)) throw new AppError(404, 'Session not found');
    const ev = d.repo.getEvent(req.params.id, seq as number);
    if (!ev) throw new AppError(404, 'Message not found');
    if (ev.t !== 'message.user' && ev.t !== 'message.assistant') throw bad('only user/assistant messages can be pinned');
    d.repo.pinMessage(req.params.id, ev.seq, ev.t === 'message.user' ? 'user' : 'assistant', ev.text);
    return publishPins(req.params.id);
  });

  app.delete('/api/sessions/:id/pins/:seq', async (req: FastifyRequest<{ Params: { id: string; seq: string } }>) => {
    const seq = Number(req.params.seq);
    if (!Number.isInteger(seq)) throw bad('seq must be an integer');
    if (!d.repo.getSession(req.params.id)) throw new AppError(404, 'Session not found');
    d.repo.unpinMessage(req.params.id, seq);
    return publishPins(req.params.id);
  });

  // Closed tasks (Tasks tab): ids ride in the body — unit ids hold '/', '#' and ':'.
  app.post('/api/sessions/:id/closed-tasks', async (req: FastifyRequest<{ Params: { id: string } }>) => {
    const { unitIds, closed } = obj(req.body);
    if (!Array.isArray(unitIds) || !unitIds.length || !unitIds.every((u) => typeof u === 'string' && u)) throw bad('unitIds must be a non-empty array of ids');
    if (typeof closed !== 'boolean') throw bad('closed must be a boolean');
    const sessionId = req.params.id;
    if (!d.repo.getSession(sessionId)) throw new AppError(404, 'Session not found');
    if (closed) d.repo.closeTasks(sessionId, unitIds as string[]);
    else for (const u of unitIds as string[]) d.repo.reopenTask(sessionId, u);
    const ids = d.repo.listClosedTasks(sessionId);
    const ev = d.bus.publish({ t: 'closed-tasks.updated', sessionId, unitIds: ids });
    d.repo.pruneClosedTaskEvents(sessionId, ev.seq);
    return ids;
  });

  app.get('/api/projects', async () => d.repo.listVisibleProjects());

  // "+ Thư mục": open the native folder chooser; one at a time so double-clicks don't stack dialogs.
  let picking = false;
  app.post('/api/projects/pick-folder', async () => {
    if (picking) throw new AppError(409, 'A folder chooser is already open');
    picking = true;
    try {
      return { root: await (d.pickFolder ?? pickFolder)() };
    } catch {
      throw new AppError(500, 'Could not open the folder chooser');
    } finally {
      picking = false;
    }
  });

  app.post('/api/projects', async (req, reply) => {
    const input = str(obj(req.body).root, 'root').trim();
    if (!isAbsolute(input)) throw bad('root must be an existing absolute folder');
    const root = resolve(input);
    if (!existsSync(root) || !statSync(root).isDirectory()) throw bad('root must be an existing absolute folder');
    const existing = d.repo.getProjectByRoot(root);
    const aidlc = await detectVersion(root);
    if (existing) {
      // Re-detect on every POST: the project may have gained/lost aidlc-docs since it was
      // registered (or the user is re-adding a hidden project to bring it back).
      if (existing.aidlc !== aidlc || !existing.visible) {
        const updated = d.repo.updateProject(existing.id, { aidlc, visible: true })!;
        await d.watcherPool.syncFromRepo();
        await d.watcherPool.refreshOne(updated.id);
        // refreshOne's parse may have written hubIdHint/operatingModel (world.doRefresh's own
        // project.updated already carried them, but re-reading here means OUR publish/response
        // isn't a stale snapshot that clobbers it as the last event for this id).
        const fresh = d.repo.getProject(updated.id)!;
        d.bus.publish({ t: 'project.updated', project: fresh });
        return reply.code(200).send(fresh);
      }
      return reply.code(200).send(existing);
    }
    const p = d.repo.registerProject({ root, aidlc, visible: true });
    // Start (or update) the watcher and do an initial parse synchronously, so a client that
    // immediately calls GET /api/projects/:id/slices right after this response sees data.
    await d.watcherPool.syncFromRepo();
    await d.watcherPool.refreshOne(p.id);
    // Re-read: refreshOne's parse may have written hubIdHint/operatingModel (see comment above).
    const fresh = d.repo.getProject(p.id)!;
    d.bus.publish({ t: 'project.updated', project: fresh });
    return reply.code(201).send(fresh);
  });

  app.patch<{ Params: { id: string }; Body: { visible?: boolean; name?: string; hubName?: string | null; hubPrompted?: boolean; inactive?: boolean; accountId?: string | null } }>('/api/projects/:id', async (req, reply) => {
    const b = obj(req.body);
    if (b.visible !== undefined && typeof b.visible !== 'boolean') throw bad('visible must be a boolean');
    if (b.name !== undefined && (typeof b.name !== 'string' || !b.name.trim())) throw bad('name must be a non-empty string');
    if (b.hubName !== undefined && b.hubName !== null && (typeof b.hubName !== 'string' || !b.hubName.trim() || b.hubName.trim().length > 40)) {
      throw bad('hubName must be 1–40 characters or null');
    }
    if (b.hubPrompted !== undefined && b.hubPrompted !== true) throw bad('hubPrompted can only be set to true');
    if (b.inactive !== undefined && typeof b.inactive !== 'boolean') throw bad('inactive must be a boolean');
    if (b.inactive === true && d.repo.listSessions().some((s) => s.projectId === req.params.id && (s.state === 'running' || s.state === 'waiting'))) {
      throw new AppError(409, 'Project still has running sessions');
    }
    if (b.accountId !== undefined && b.accountId !== null && (typeof b.accountId !== 'string' || !d.accounts?.list().some((a) => a.id === b.accountId))) {
      throw bad('accountId must be a known account id or null');
    }
    const patch: { visible?: boolean; name?: string } = {};
    if (b.visible !== undefined) patch.visible = b.visible;
    if (b.name !== undefined) patch.name = b.name.trim();
    const p = d.repo.updateProject(req.params.id, patch);
    if (!p) throw new AppError(404, 'Project not found');
    let out = p;
    if (b.hubName !== undefined || b.hubPrompted !== undefined) {
      out = d.repo.updateProjectHub(p.id, {
        ...(b.hubName !== undefined ? { hubName: b.hubName === null ? null : b.hubName.trim() } : {}),
        ...(b.hubPrompted ? { hubPrompted: true } : {}),
      })!;
    }
    if (b.inactive !== undefined) out = d.repo.setProjectInactive(p.id, b.inactive)!;
    if (b.accountId !== undefined) out = d.repo.setProjectAccount(p.id, b.accountId)!;
    // Reconciles watchers for visibility changes; also restarts a project's watcher if its
    // aidlc version changed (see WatcherPool.syncFromRepo).
    await d.watcherPool.syncFromRepo();
    d.bus.publish({ t: 'project.updated', project: out });
    return out;
  });

  const iconDir = join(d.cfg.dataDir, 'hub-icons');
  const needProject = (id: string) => { const p = d.repo.getProject(id); if (!p) throw new AppError(404, 'Project not found'); return p; };
  const clearIcons = (id: string) => { for (const ext of Object.keys(ICON_TYPES)) rmSync(join(iconDir, `${id}.${ext}`), { force: true }); };

  app.put<{ Params: { id: string } }>('/api/projects/:id/hub-icon', async (req) => {
    needProject(req.params.id);
    const b = obj(req.body);
    const bytes = Buffer.from(str(b.dataBase64, 'dataBase64'), 'base64');
    const ext = validateIcon(str(b.mediaType, 'mediaType'), bytes);
    mkdirSync(iconDir, { recursive: true });
    clearIcons(req.params.id);
    const file = `${req.params.id}.${ext}`;
    writeFileSync(join(iconDir, file), bytes);
    const p = d.repo.updateProjectHub(req.params.id, { hubIcon: { file, version: String(Date.now()) } })!;
    d.bus.publish({ t: 'project.updated', project: p });
    return p;
  });

  app.delete<{ Params: { id: string } }>('/api/projects/:id/hub-icon', async (req) => {
    needProject(req.params.id);
    clearIcons(req.params.id);
    const p = d.repo.updateProjectHub(req.params.id, { hubIcon: null })!;
    d.bus.publish({ t: 'project.updated', project: p });
    return p;
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/hub-icon', async (req, reply) => {
    needProject(req.params.id);
    const file = d.repo.getHubIconFile(req.params.id);
    if (!file) throw new AppError(404, 'No icon');
    let bytes: Buffer;
    try { bytes = readFileSync(join(iconDir, file)); } catch { throw new AppError(404, 'No icon'); }
    const ext = file.split('.').pop() as IconExt;
    reply.header('content-type', ICON_TYPES[ext]).header('cache-control', 'no-cache')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'");
    return reply.send(bytes);
  });

  app.patch<{ Params: { id: string; zoneKey: string } }>('/api/projects/:id/zones/:zoneKey', async (req) => {
    const { id, zoneKey } = req.params;
    needProject(id);
    const zones = d.world.getZones(id);
    const zone = zones.find((z) => z.key === zoneKey);
    if (!zone) throw new AppError(404, 'Zone not found');
    const b = obj(req.body);
    if (b.mergeInto !== undefined) {
      const target = zones.find((z) => z.key === b.mergeInto && z.key !== zoneKey);
      if (!target) throw bad('mergeInto must be another zone of this project');
      for (const raw of zone.rawKeys) d.repo.setZoneAlias(id, { rawKey: raw, zoneKey: target.key, label: target.label });
    } else {
      if (typeof b.label !== 'string' || !b.label.trim() || b.label.trim().length > 40) throw bad('label must be 1–40 characters');
      for (const raw of zone.rawKeys) d.repo.setZoneAlias(id, { rawKey: raw, zoneKey, label: b.label.trim() });
    }
    await d.world.recomputeZones(id);
    return d.world.getZones(id);
  });

  app.delete<{ Params: { id: string; zoneKey: string; rawKey: string } }>('/api/projects/:id/zones/:zoneKey/raw/:rawKey', async (req) => {
    const { id, zoneKey, rawKey } = req.params;
    needProject(id);
    const zone = d.world.getZones(id).find((z) => z.key === zoneKey);
    if (!zone || !zone.rawKeys.includes(rawKey)) throw new AppError(404, 'Zone not found');
    d.repo.deleteZoneAlias(id, rawKey);
    await d.world.recomputeZones(id);
    return d.world.getZones(id);
  });

  app.get('/api/projects/suggested', async () => {
    const dir = d.cfg.projectsDir;
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      // Missing dir, a file where a dir is expected, or unreadable (permissions) — no suggestions.
      return [];
    }
    // Recover each folder's REAL project root from the cwd recorded in one of its session
    // transcripts (reader.ts already extracts this for the history feature) rather than
    // guessing from the folder name: Claude Code's folder-naming convention replaces every
    // '/' (and other characters) with '-', which is lossy for any root containing a literal
    // '-' — i.e. nearly every real project name — so decoding the folder name would silently
    // invent a wrong path.
    await scanHistory(d.repo, dir);
    const rootByFolder = new Map<string, string>();
    for (const h of d.repo.listHistory()) { // ordered most-recent-first; first write per folder wins
      const folder = dirname(h.file);
      if (!rootByFolder.has(folder)) rootByFolder.set(folder, h.projectRoot);
    }
    // Exclude only VISIBLE projects (addendum §6: roots "chưa visible"). A hidden project stays
    // suggested, marked `hidden`, so it can be brought back from the dialog (POST un-hides) — I5.
    const all = d.repo.listProjects();
    const alreadyAdded = new Set(all.filter((p) => p.visible).map((p) => resolve(p.root)));
    const hiddenRoots = new Set(all.filter((p) => !p.visible).map((p) => resolve(p.root)));
    const out: SuggestedProjectDTO[] = [];
    const seen = new Set<string>();
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const full = join(dir, e.name);
      // Fall back to the naive dash-decode only when this folder has no readable transcript
      // to recover a real cwd from (e.g. empty or fully-corrupt session files).
      const fallback = '/' + e.name.replace(/^-/, '').replace(/-/g, '/');
      const root = resolve(rootByFolder.get(full) ?? fallback);
      if (alreadyAdded.has(root) || seen.has(root)) continue;
      seen.add(root);
      const exists = existsSync(root);
      const aidlc = exists ? await detectVersion(root) : 'none';
      out.push({ root, name: root.split('/').filter(Boolean).pop() ?? root, aidlc, exists, ...(hiddenRoots.has(root) ? { hidden: true } : {}) });
    }
    // Hidden projects added by typed path have no ~/.claude/projects folder — list them too.
    for (const p of all) {
      const root = resolve(p.root);
      if (p.visible || seen.has(root)) continue;
      seen.add(root);
      const exists = existsSync(root);
      out.push({ root, name: p.name, aidlc: exists ? await detectVersion(root) : 'none', exists, hidden: true });
    }
    return out;
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/slices', async (req) => {
    const p = d.repo.getProject(req.params.id);
    if (!p) throw new AppError(404, 'Project not found');
    return d.world.getSlices(p.id);
  });

  /** Slash commands for the project's new/empty composer: cached per cwd, else a one-off claude probe (≤15 s). */
  app.get<{ Params: { id: string } }>('/api/projects/:id/commands', async (req) => {
    return { commands: await d.sessions.projectCommands(req.params.id) };
  });

  app.get('/api/project-suggestions', async () => {
    await scanHistory(d.repo, d.cfg.projectsDir);
    return projectSuggestions(d.repo);
  });

  app.get('/api/history', async (req) => {
    await scanHistory(d.repo, d.cfg.projectsDir);
    const root = obj(req.query).root;
    return d.repo.listHistory(typeof root === 'string' && root ? root : undefined);
  });

  app.get('/api/history/:id/transcript', async (req: FastifyRequest<{ Params: { id: string } }>) => {
    const h = d.repo.getHistory(req.params.id);
    if (!h || !existsSync(h.file)) throw new AppError(404, 'History not found');
    // A conversation a session is running right now keeps its running subagents; a past one ends them at the end of the file.
    const live = d.repo.listSessions().some((s) => s.claudeSessionId === h.claudeSessionId && (s.state === 'running' || s.state === 'waiting'));
    return readTranscript(h.file, `history:${h.claudeSessionId}`, 500, { live });
  });

  app.get('/api/models/:vendor', async (req: FastifyRequest<{ Params: { vendor: string } }>) => {
    const { vendor } = req.params;
    if (!isVendor(vendor)) throw bad('vendor must be claude, codex or opencode');
    return { models: d.models ? await d.models.list(vendor) : [] };
  });

  app.post('/api/sessions', async (req, reply) => {
    const b = obj(req.body);
    const projectId = str(b.projectId, 'projectId');
    const settings = parseSettingsPatch(b); // validate before any side effect (history read, spawn)
    if (b.vendor !== undefined && !isVendor(b.vendor)) throw bad('vendor must be claude, codex or opencode');
    const vendor: Vendor | undefined = b.vendor;
    if (b.model !== undefined && b.model !== null && !isModelId(b.model)) throw bad('model must be null or a model id');
    const model: string | null = b.model ?? null;
    let prompt = parseInput(b);
    let title = typeof b.title === 'string' ? b.title : undefined;
    let resumeId = typeof b.resumeId === 'string' ? b.resumeId : null;
    let sliceId: string | null = null;
    if (b.sliceId !== undefined && b.sliceId !== null) {
      if (typeof b.sliceId !== 'string') throw bad('sliceId must be a string');
      const slice = d.repo.getSliceById(b.sliceId);
      if (!slice || slice.projectId !== projectId) throw new AppError(400, 'sliceId does not belong to project');
      sliceId = b.sliceId;
    }
    if (typeof b.continueFrom === 'string') {
      const h = d.repo.getHistory(b.continueFrom);
      if (!h) throw new AppError(404, 'History not found');
      const bodies = await readTranscript(h.file, 'continue');
      prompt = { ...prompt, text: buildContinuationPrompt(bodies, prompt.text) };
      title ??= h.title;
      resumeId = null;
    }
    const s = d.sessions.create({ projectId, prompt, resumeId, title, sliceId, vendor, model, ...settings });
    // Picked on the New-session screen: the next one starts on it too (spec §4). Only here — children, gate
    // sessions and other internal creates must not move the user's default, nor a pick a resume overrode (→ Claude).
    if (vendor && vendor === s.vendor && d.accounts && d.accounts.defaultVendor() !== vendor) d.accounts.setDefaultVendor(vendor);
    return reply.code(201).send(s);
  });

  app.post('/api/sessions/:id/messages', async (req: FastifyRequest<{ Params: { id: string } }>) =>
    d.sessions.send(req.params.id, parseInput(obj(req.body))));

  app.post('/api/sessions/:id/interrupt', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    await d.sessions.interrupt(req.params.id);
    // A prompt left pending would keep a zombie card and the session stuck in 'waiting'.
    d.broker.cancelForSession(req.params.id);
    return reply.code(204).send();
  });

  app.post('/api/sessions/:id/close', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    await d.sessions.close(req.params.id);
    return reply.code(204).send();
  });

  /** `/clear` (spec §8): resets the Claude context; 409 while busy. Returns the session. */
  app.post<{ Params: { id: string } }>('/api/sessions/:id/clear', async (req) => d.sessions.clear(req.params.id));

  /** "Mark Done": stops the process, state → done (409 while running). */
  app.post<{ Params: { id: string } }>('/api/sessions/:id/done', async (req) => d.sessions.markDone(req.params.id));

  app.patch<{ Params: { id: string } }>('/api/sessions/:id', async (req) => {
    const b = obj(req.body);
    if (b.title !== undefined) {
      if (typeof b.title !== 'string' || !b.title.trim()) throw bad('title must be a non-empty string');
    }
    if (b.favorite !== undefined && typeof b.favorite !== 'boolean') throw bad('favorite must be a boolean');
    if (b.needsReview !== undefined && typeof b.needsReview !== 'boolean') throw bad('needsReview must be a boolean');
    if (b.inReview !== undefined && typeof b.inReview !== 'boolean') throw bad('inReview must be a boolean');
    if (b.archived !== undefined && typeof b.archived !== 'boolean') throw bad('archived must be a boolean');
    if (b.groupId !== undefined && b.groupId !== null && typeof b.groupId !== 'string') throw bad('groupId must be a string or null');
    if (b.following !== undefined && typeof b.following !== 'boolean') throw bad('following must be a boolean');
    const cur = d.repo.getSession(req.params.id);
    if (!cur) throw new AppError(404, `Session not found: ${req.params.id}`);
    if (b.following !== undefined && !cur.parentId) throw bad('following applies only to a spawned (child) session');
    if (typeof b.groupId === 'string') {
      const g = d.repo.getGroup(b.groupId);
      if (!g || g.projectId !== cur.projectId) throw bad('groupId must be a group of the session\'s project');
    }
    const patch: SessionPatch = {};
    if (b.title !== undefined) patch.title = (b.title as string).trim();
    if (b.favorite !== undefined) patch.favorite = b.favorite as boolean;
    if (b.needsReview !== undefined) patch.needsReview = b.needsReview as boolean; // "Mark Done"
    if (b.inReview !== undefined) patch.inReview = b.inReview as boolean; // "In Review" (waits for verification)
    if (b.groupId !== undefined) patch.groupId = b.groupId as string | null;
    if (b.archived !== undefined) patch.archivedAt = b.archived ? cur.archivedAt ?? new Date().toISOString() : null;
    if (b.following !== undefined) patch.following = b.following as boolean;
    if (Object.keys(patch).length === 0) throw bad('no patchable fields provided');
    // Moving between groups or archiving is filing, not activity; Unarchive is activity (restarts the archive clock).
    const touch = b.archived === false || patch.title !== undefined || patch.favorite !== undefined || patch.needsReview !== undefined || patch.inReview !== undefined;
    const updated = d.repo.updateSession(req.params.id, patch, { touch });
    if (patch.needsReview === false) d.bus.publish({ t: 'session.reviewed', sessionId: updated.id }); // the line drops its 👋
    d.bus.publish({ t: 'session.updated', session: updated });
    return updated;
  });

  // Session groups: user folders inside a project. Every change republishes the project's full list.
  const publishGroups = (projectId: string) => d.bus.publish({ t: 'groups.updated', projectId, groups: d.repo.listGroups(projectId) });
  const groupName = (v: unknown): string => {
    if (typeof v !== 'string' || !v.trim()) throw bad('name must be a non-empty string');
    return v.trim().slice(0, 80);
  };

  app.post<{ Params: { id: string } }>('/api/projects/:id/groups', async (req, reply) => {
    if (!d.repo.getProject(req.params.id)) throw new AppError(404, 'Project not found');
    const g = d.repo.insertGroup(req.params.id, groupName(obj(req.body).name));
    publishGroups(g.projectId);
    return reply.code(201).send(g);
  });

  app.patch<{ Params: { id: string } }>('/api/groups/:id', async (req) => {
    const g = d.repo.renameGroup(req.params.id, groupName(obj(req.body).name));
    publishGroups(g.projectId);
    return g;
  });

  app.delete<{ Params: { id: string } }>('/api/groups/:id', async (req, reply) => {
    const g = d.repo.getGroup(req.params.id);
    if (!g) throw new AppError(404, 'Group not found');
    for (const id of d.repo.deleteGroup(g.id)) d.bus.publish({ t: 'session.updated', session: d.repo.getSession(id)! });
    publishGroups(g.projectId);
    return reply.code(204).send();
  });

  /** Sidebar "Clear": drops the session's ❓ (open questions → stale) and its 👋 (like Mark Done, purple dot untouched). */
  app.post<{ Params: { id: string } }>('/api/sessions/:id/dismiss', async (req, reply) => {
    if (!d.repo.getSession(req.params.id)) throw new AppError(404, 'Session not found');
    d.broker.cancelForSession(req.params.id);
    d.bus.publish({ t: 'session.reviewed', sessionId: req.params.id });
    return reply.code(204).send();
  });

  app.delete<{ Params: { id: string } }>('/api/sessions/:id', async (req, reply) => {
    await d.sessions.remove(req.params.id);
    return reply.code(204).send();
  });

  app.patch<{ Params: { id: string } }>('/api/sessions/:id/settings', async (req) =>
    d.sessions.updateSettings(req.params.id, parseSettingsPatch(req.body)));

  /** Per-session account (spec §5): pins the session; the next message resumes on it. Returns the session. */
  app.post<{ Params: { id: string } }>('/api/sessions/:id/account', async (req) => {
    const { accountId } = obj(req.body);
    if (typeof accountId !== 'string' || !accountId) throw bad('accountId must be a non-empty string');
    return d.sessions.setAccount(req.params.id, accountId);
  });

  if (d.accounts && d.poller) registerAccountRoutes(app, { accounts: d.accounts, poller: d.poller, sessions: d.sessions });
  if (d.mcpLogins) registerMcpRoutes(app, { repo: d.repo, logins: d.mcpLogins, sessions: d.sessions });
  registerFsRoutes(app, { repo: d.repo });
  if (d.companion) registerCompanionRoutes(app, { companion: d.companion });

  app.post('/api/interactions/:id/answer', async (req: FastifyRequest<{ Params: { id: string } }>) => {
    // Validate + answer FIRST: a 404/409/400 here must never trigger a routed message
    // (thrown AppErrors propagate to the error handler below, untouched).
    const done = d.broker.answer(req.params.id, parseAnswer(obj(req.body).answer));
    // Routing (spec 5.2 step 3) applies only to slice-scoped gates; permission/question
    // answers are returned unchanged, as before.
    if (done.kind !== 'gate' || !done.sliceId) return done;
    try {
      // Named `routedSessionId` (not `sessionId`) so this never overwrites the Interaction's
      // own `sessionId` field (its originating session, unrelated to gate routing).
      const routedSessionId = await routeGateAnswer({ repo: d.repo, sessions: d.sessions }, done);
      return { ...done, routedSessionId };
    } catch (err) {
      // The interaction is already answered at this point; a routing failure must not
      // roll that back or bubble up as a 5xx — surface it inline for the UI instead.
      console.error('[gateRouter] failed to route gate answer', err);
      return { ...done, routeError: err instanceof Error ? err.message : String(err) };
    }
  });

  app.post('/internal/permission', async (req, reply) => {
    const b = obj(req.body);
    const r: PermissionRequest = {
      sessionId: str(b.sessionId, 'sessionId'), toolName: str(b.toolName, 'toolName'),
      input: obj(b.input), toolUseId: typeof b.toolUseId === 'string' ? b.toolUseId : null,
    };
    // The bridge aborts the held request when claude cancels the tool call (or dies): expire the prompt then.
    const gone = new AbortController();
    reply.raw.on('close', () => { if (!reply.raw.writableFinished) gone.abort(); });
    return d.permissions.handle(r, gone.signal);
  });

  const reports = new ReportService({ repo: d.repo, bus: d.bus });
  app.post('/internal/report', async (req) => {
    const b = obj(req.body);
    return reports.handle(str(b.sessionId, 'sessionId'), str(b.tool, 'tool'), obj(b.input));
  });

  // Spawn (spec session-spawn): held like /internal/permission until the user answers the parent's spawn card.
  const spawns = new SpawnService({ repo: d.repo, bus: d.bus, broker: d.broker, sessions: d.sessions, onWaiting: (s, w) => d.sessions.setWaiting(s, w) });
  app.post('/internal/spawn', async (req, reply) => {
    const b = obj(req.body);
    const gone = new AbortController();
    reply.raw.on('close', () => { if (!reply.raw.writableFinished) gone.abort(); });
    const out = await spawns.spawn(str(b.sessionId, 'sessionId'), {
      projectId: str(b.projectId, 'projectId'), prompt: str(b.prompt, 'prompt'), title: typeof b.title === 'string' ? b.title : undefined,
    }, gone.signal);
    return reply.code(201).send(out);
  });
  app.post('/internal/spawn-batch', async (req, reply) => {
    const b = obj(req.body);
    if (!Array.isArray(b.sessions)) throw bad('sessions must be an array');
    const reqs = b.sessions.map((v: unknown, i: number): SpawnBatchRequest => {
      const r = obj(v);
      if (r.items !== undefined && (!Array.isArray(r.items) || !r.items.every((x: unknown) => typeof x === 'string'))) throw bad(`sessions[${i}].items must be an array of strings`);
      if (r.vendor !== undefined && !isVendor(r.vendor)) throw bad(`sessions[${i}].vendor must be 'claude', 'codex' or 'opencode'`);
      return { projectId: str(r.projectId, `sessions[${i}].projectId`), title: str(r.title, `sessions[${i}].title`), prompt: str(r.prompt, `sessions[${i}].prompt`), items: r.items, vendor: r.vendor };
    });
    const gone = new AbortController();
    reply.raw.on('close', () => { if (!reply.raw.writableFinished) gone.abort(); });
    return reply.code(201).send(await spawns.spawnBatch(str(b.sessionId, 'sessionId'), reqs, gone.signal));
  });
  app.get('/internal/projects', async () => spawns.projects());
  app.get('/internal/children', async (req) => spawns.children(str(obj(req.query).sessionId, 'sessionId')));
  app.get('/internal/child-result', async (req) => {
    const q = obj(req.query);
    return spawns.childResult(str(q.sessionId, 'sessionId'), str(q.childId, 'childId'));
  });

  app.get('/ws', { websocket: true }, (socket, req) => {
    const q = obj(req.query);
    const since = Number(q.since ?? 0) || 0;
    for (const e of d.bus.since(since)) socket.send(JSON.stringify(e));
    const off = d.bus.subscribe((e) => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(e)); });
    socket.on('close', off);
    // The UI tags its event socket with its presence clientId: a dropped socket = tab gone, not focused.
    if (typeof q.client === 'string' && q.client) {
      const client = q.client;
      socket.on('close', () => presence.disconnect(client));
    }
  });

  app.get('/api/terminal/ws', { websocket: true }, (socket) => openTerminalSocket(socket));

  if (d.cfg.uiDir) {
    await app.register(fastifyStatic, { root: d.cfg.uiDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/')) return reply.sendFile('index.html');
      return reply.code(404).send({ error: 'Not found' });
    });
  }

  return app;
}
