import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { existsSync, statSync, type Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, isAbsolute, resolve, join, dirname } from 'node:path';
import type { ImageInput, InteractionAnswer, PinnedMessageDTO, StateSnapshot, UserInput } from '@af/shared';
import { EFFORT_LEVELS, PERMISSION_MODES, isEffortLevel, isPermissionMode, type SessionSettingsPatch } from '@af/shared';
import type { Config } from '../config.ts';
import type { Repo } from '../store/repo.ts';
import type { EventBus } from '../events/bus.ts';
import type { Broker } from '../interactions/broker.ts';
import type { SessionManager } from '../sessions/manager.ts';
import type { PermissionService, PermissionRequest } from '../interactions/permission.ts';
import type { AgentTracker } from '../agents/tracker.ts';
import type { AccountService } from '../accounts/service.ts';
import type { UsagePoller } from '../accounts/probe.ts';
import { registerAccountRoutes } from './accountRoutes.ts';
import { registerFsRoutes } from './fsRoutes.ts';
import { scanHistory, readTranscript, projectSuggestions, buildContinuationPrompt } from '../history/reader.ts';
import { makeGuard, checkAccess } from '../security.ts';
import { AppError, bad, obj } from '../util/errors.ts';

/** GET /api/projects/suggested item. `hidden` marks a registered-but-hidden project (re-add un-hides). */
interface SuggestedProjectDTO { root: string; name: string; exists: boolean; hidden?: boolean }

export interface ServerDeps {
  cfg: Config; token: string; repo: Repo; bus: EventBus; broker: Broker; sessions: SessionManager; permissions: PermissionService;
  /** Agent projection (the sidebar's background-subagent dot). Optional so older test bootstraps keep working (they get `agents: []`). */
  agents?: AgentTracker;
  /** Multi-account (spec accounts). Optional so older test bootstraps keep working. */
  accounts?: AccountService; poller?: UsagePoller;
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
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
  const guard = makeGuard(d.cfg.port, d.cfg.devOrigins, d.token);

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
    const isWs = route === '/ws' || route === '/api/fs/ws';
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
    if (err instanceof AppError) return reply.code(err.status).send({ error: err.message });
    if ((err as any).statusCode && (err as any).statusCode < 500) return reply.code((err as any).statusCode).send({ error: (err as any).message });
    console.error('[http]', err);
    return reply.code(500).send({ error: 'Internal error' });
  });

  await app.register(websocket);

  app.get('/api/state', async (): Promise<StateSnapshot> => ({
    projects: d.repo.listProjects(), sessions: d.repo.listSessions(), interactions: d.broker.pending(),
    agents: d.agents?.list() ?? [], pins: d.repo.listAllPins(), mcp: d.sessions.mcpStatus(),
    ...(d.accounts ? { accounts: d.accounts.list(), settings: d.accounts.settings() } : {}),
    lastSeq: d.bus.lastSeq(),
  }));

  app.get('/api/sessions/:id/events', async (req: FastifyRequest<{ Params: { id: string } }>) => {
    if (!d.repo.getSession(req.params.id)) throw new AppError(404, 'Session not found');
    return d.repo.eventsForSession(req.params.id, { excludeTypes: ['pins.updated'] });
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

  app.get('/api/projects', async () => d.repo.listVisibleProjects());

  app.post('/api/projects', async (req, reply) => {
    const input = str(obj(req.body).root, 'root').trim();
    if (!isAbsolute(input)) throw bad('root must be an existing absolute folder');
    const root = resolve(input);
    if (!existsSync(root) || !statSync(root).isDirectory()) throw bad('root must be an existing absolute folder');
    const existing = d.repo.getProjectByRoot(root);
    if (existing) {
      // Re-adding a hidden project brings it back.
      if (!existing.visible) {
        const updated = d.repo.updateProject(existing.id, { visible: true })!;
        d.bus.publish({ t: 'project.updated', project: updated });
        return reply.code(200).send(updated);
      }
      return reply.code(200).send(existing);
    }
    const p = d.repo.registerProject({ root, visible: true });
    d.bus.publish({ t: 'project.updated', project: p });
    return reply.code(201).send(p);
  });

  app.patch<{ Params: { id: string }; Body: { visible?: boolean; name?: string } }>('/api/projects/:id', async (req, reply) => {
    const b = obj(req.body);
    if (b.visible !== undefined && typeof b.visible !== 'boolean') throw bad('visible must be a boolean');
    if (b.name !== undefined && (typeof b.name !== 'string' || !b.name.trim())) throw bad('name must be a non-empty string');
    const patch: { visible?: boolean; name?: string } = {};
    if (b.visible !== undefined) patch.visible = b.visible;
    if (b.name !== undefined) patch.name = b.name.trim();
    const p = d.repo.updateProject(req.params.id, patch);
    if (!p) throw new AppError(404, 'Project not found');
    d.bus.publish({ t: 'project.updated', project: p });
    return p;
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
      out.push({ root, name: basename(root) || root, exists, ...(hiddenRoots.has(root) ? { hidden: true } : {}) });
    }
    // Hidden projects added by typed path have no ~/.claude/projects folder — list them too.
    for (const p of all) {
      const root = resolve(p.root);
      if (p.visible || seen.has(root)) continue;
      seen.add(root);
      out.push({ root, name: p.name, exists: existsSync(root), hidden: true });
    }
    return out;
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

  app.post('/api/sessions', async (req, reply) => {
    const b = obj(req.body);
    const projectId = str(b.projectId, 'projectId');
    const settings = parseSettingsPatch(b); // validate before any side effect (history read, spawn)
    let prompt = parseInput(b);
    let title = typeof b.title === 'string' ? b.title : undefined;
    let resumeId = typeof b.resumeId === 'string' ? b.resumeId : null;
    if (typeof b.continueFrom === 'string') {
      const h = d.repo.getHistory(b.continueFrom);
      if (!h) throw new AppError(404, 'History not found');
      const bodies = await readTranscript(h.file, 'continue');
      prompt = { ...prompt, text: buildContinuationPrompt(bodies, prompt.text) };
      title ??= h.title;
      resumeId = null;
    }
    const s = d.sessions.create({ projectId, prompt, resumeId, title, ...settings });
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

  app.patch<{ Params: { id: string }; Body: { title?: string; favorite?: boolean; needsReview?: boolean } }>('/api/sessions/:id', async (req) => {
    const b = obj(req.body);
    if (b.title !== undefined) {
      if (typeof b.title !== 'string' || !b.title.trim()) throw bad('title must be a non-empty string');
    }
    if (b.favorite !== undefined && typeof b.favorite !== 'boolean') throw bad('favorite must be a boolean');
    if (b.needsReview !== undefined && typeof b.needsReview !== 'boolean') throw bad('needsReview must be a boolean');
    const patch: { title?: string; favorite?: boolean; needsReview?: boolean } = {};
    if (b.title !== undefined) patch.title = b.title.trim();
    if (b.favorite !== undefined) patch.favorite = b.favorite;
    if (b.needsReview !== undefined) patch.needsReview = b.needsReview; // "Mark Done"
    if (Object.keys(patch).length === 0) throw bad('no patchable fields provided');
    const updated = d.repo.updateSession(req.params.id, patch); // throws AppError(404) if missing
    d.bus.publish({ t: 'session.updated', session: updated });
    return updated;
  });

  app.delete<{ Params: { id: string } }>('/api/sessions/:id', async (req, reply) => {
    await d.sessions.remove(req.params.id);
    return reply.code(204).send();
  });

  app.patch<{ Params: { id: string } }>('/api/sessions/:id/settings', async (req) =>
    d.sessions.updateSettings(req.params.id, parseSettingsPatch(req.body)));

  if (d.accounts && d.poller) registerAccountRoutes(app, { accounts: d.accounts, poller: d.poller, sessions: d.sessions });
  registerFsRoutes(app, { repo: d.repo });

  app.post('/api/interactions/:id/answer', async (req: FastifyRequest<{ Params: { id: string } }>) =>
    d.broker.answer(req.params.id, parseAnswer(obj(req.body).answer)));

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

  app.get('/ws', { websocket: true }, (socket, req) => {
    const since = Number(obj(req.query).since ?? 0) || 0;
    for (const e of d.bus.since(since)) socket.send(JSON.stringify(e));
    const off = d.bus.subscribe((e) => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(e)); });
    socket.on('close', off);
  });

  if (d.cfg.uiDir) {
    await app.register(fastifyStatic, { root: d.cfg.uiDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/')) return reply.sendFile('index.html');
      return reply.code(404).send({ error: 'Not found' });
    });
  }

  return app;
}
