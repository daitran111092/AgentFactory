import type { FastifyInstance } from 'fastify';
import type { McpServerDTO } from '@af/shared';
import type { McpLoginService } from '../mcp/login.ts';
import { findMcpRemoteServers } from '../runner/mcpRemote.ts';
import { listSessionMcp } from '../runner/projectMcp.ts';
import type { SessionManager } from '../sessions/manager.ts';
import type { Repo } from '../store/repo.ts';
import { AppError } from '../util/errors.ts';

/** Per-session MCP routes: the servers come from the session's cwd (`.mcp.json` + `~/.claude.json`); `login.env` never leaves the daemon.
 *  Codex/OpenCode sessions use their own MCP config, so their list is empty and their actions 404. */
export function registerMcpRoutes(app: FastifyInstance, d: { repo: Repo; logins: McpLoginService; sessions: Pick<SessionManager, 'reconnect'> }): void {
  const cwdOf = (id: string): string | null => {
    const s = d.repo.getSession(id);
    if (!s) throw new AppError(404, 'Session not found');
    return s.vendor === 'claude' ? s.cwd : null;
  };

  app.get<{ Params: { id: string } }>('/api/sessions/:id/mcp', async (req): Promise<McpServerDTO[]> => {
    const cwd = cwdOf(req.params.id);
    if (cwd === null) return [];
    const remote = new Map(findMcpRemoteServers(cwd).map((r) => [r.name, r]));
    return listSessionMcp(cwd).map(({ name, scope }) => {
      const r = remote.get(name);
      if (!r) return { name, scope, action: 'reconnect' };
      const st = d.logins.state(r.url);
      return { name, scope, action: 'login', url: r.url, state: st?.state ?? null, ...(st?.error ? { error: st.error } : {}) };
    });
  });

  app.post<{ Params: { id: string; name: string } }>('/api/sessions/:id/mcp/:name/login', async (req, reply) => {
    const cwd = cwdOf(req.params.id);
    const server = cwd === null ? undefined : findMcpRemoteServers(cwd).find((s) => s.name === req.params.name);
    if (!server) throw new AppError(404, 'MCP server not found');
    return reply.code(202).send({ state: d.logins.start(server) });
  });

  app.post<{ Params: { id: string; name: string } }>('/api/sessions/:id/mcp/:name/reconnect', async (req, reply) => {
    const cwd = cwdOf(req.params.id);
    if (cwd === null || !listSessionMcp(cwd).some((s) => s.name === req.params.name)) throw new AppError(404, 'MCP server not found');
    return reply.code(202).send({ suspended: await d.sessions.reconnect(req.params.id) });
  });
}
