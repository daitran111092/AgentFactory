import { sep } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Repo } from '../store/repo.ts';
import { AppError, bad, obj } from '../util/errors.ts';
import { allowedBases, assertRoot } from '../fs/guard.ts';
import { listAllFiles } from '../fs/files.ts';
import { listDir } from '../fs/list.ts';
import { readFileView } from '../fs/read.ts';
import { writeFile } from '../fs/write.ts';
import { ROOT_EVENT_TYPES, sessionRoots } from '../fs/roots.ts';
import { FsWatchSet } from '../fs/watch.ts';
import type { FsClientFrame, FsServerFrame } from '@af/shared';

type Q = { Querystring: Record<string, unknown> };

const str = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || !v) throw bad(`${name} is required`);
  return v;
};
const optStr = (v: unknown, name: string): string => {
  if (v === undefined) return '';
  if (typeof v !== 'string') throw bad(`${name} must be a string`);
  return v;
};

/** Read-only file viewer routes. Allowed bases are recomputed per request so new projects/sessions apply at once. */
export function registerFsRoutes(app: FastifyInstance, d: { repo: Repo }): void {
  // The realpath returned by assertRoot (never the client-supplied root) is what the fs helpers get.
  const rootOf = (q: Record<string, unknown>) => assertRoot(str(q.root, 'root'), allowedBases(d.repo));

  app.get<Q>('/api/fs/roots', async (req) => {
    const id = str(req.query.session, 'session');
    const s = d.repo.getSession(id);
    if (!s) throw new AppError(404, `Session not found: ${id}`);
    const res = await sessionRoots(s.cwd, d.repo.eventsOfTypes(id, ROOT_EVENT_TYPES));
    // Only offer roots list/read would accept (a missing one under a base is a 404 there, so it stays).
    const bases = allowedBases(d.repo);
    const allowed = (p: string): boolean => {
      try { assertRoot(p, bases); return true; } catch (e) { return e instanceof AppError && e.status === 404; }
    };
    const roots = res.roots.filter((r) => allowed(r.path));
    if (roots.some((r) => r.path === res.recent)) return { ...res, roots };
    const cwd = res.roots[0].path;
    const inCwd = res.recentFile !== null && (res.recentFile === cwd || res.recentFile.startsWith(cwd.endsWith(sep) ? cwd : cwd + sep));
    return { roots, recent: cwd, recentFile: inCwd ? res.recentFile : null };
  });
  app.get<Q>('/api/fs/list', async (req) => listDir(rootOf(req.query), optStr(req.query.path, 'path')));
  app.get<Q>('/api/fs/files', async (req) => listAllFiles(rootOf(req.query)));
  app.get<Q>('/api/fs/read', async (req) => readFileView(rootOf(req.query), str(req.query.path, 'path')));

  app.put<{ Body: unknown }>('/api/fs/write', async (req) => {
    const b = obj(req.body);
    if (typeof b.content !== 'string') throw bad('content must be a string');
    if (b.baseMtimeMs !== null && (typeof b.baseMtimeMs !== 'number' || !Number.isFinite(b.baseMtimeMs))) throw bad('baseMtimeMs must be a number or null');
    return writeFile(rootOf(b), str(b.path, 'path'), b.content, b.baseMtimeMs);
  });

  // Watches what the UI shows; each socket owns one FsWatchSet. Roots are re-validated against fresh bases on every frame.
  app.get('/api/fs/ws', { websocket: true }, (socket) => {
    const set = new FsWatchSet((changed) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ changed } satisfies FsServerFrame));
    });
    socket.on('message', (raw) => {
      let frame: Partial<FsClientFrame>;
      try { frame = JSON.parse(String(raw)); } catch { return; }
      if (!frame || typeof frame !== 'object' || !Array.isArray(frame.watch)) return;
      set.set(frame.watch, allowedBases(d.repo)).catch(() => undefined);
    });
    socket.on('close', () => { void set.close(); });
    socket.on('error', () => { void set.close(); });
  });
}
