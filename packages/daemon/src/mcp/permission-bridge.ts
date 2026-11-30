// Launched by `claude` via --mcp-config. Relays permission prompts to the Agent Factory daemon.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { fetch, Agent } from 'undici';
import { z } from 'zod';

const url = process.env.FACTORY_URL ?? '';
const token = process.env.FACTORY_TOKEN ?? '';
const sessionId = process.env.FACTORY_SESSION ?? '';
const dispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 }); // the user may take hours to answer

const deny = (message: string) => ({ content: [{ type: 'text' as const, text: JSON.stringify({ behavior: 'deny', message }) }] });

const server = new McpServer({ name: 'factory', version: '0.1.0' });
server.tool(
  'permission',
  'Routes Claude Code permission prompts and questions to the Agent Factory app.',
  { tool_name: z.string(), input: z.record(z.string(), z.unknown()), tool_use_id: z.string().optional() },
  async ({ tool_name, input, tool_use_id }, extra) => {
    try {
      const res = await fetch(`${url}/internal/permission`, {
        method: 'POST', dispatcher, signal: extra.signal, // an MCP cancellation aborts the held request
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ sessionId, toolName: tool_name, input, toolUseId: tool_use_id ?? null }),
      });
      if (!res.ok) return deny(`Agent Factory returned HTTP ${res.status}.`);
      return { content: [{ type: 'text' as const, text: await res.text() }] };
    } catch (err) {
      return deny(`Agent Factory is unreachable: ${(err as Error).message}`);
    }
  },
);
// Reported line (spec reported-line §2): the main agent reports its own progress; the daemon checks and stores it.
type Reply = { content: { type: 'text'; text: string }[]; isError: boolean };
const reply = (text: string, isError: boolean): Reply => ({ content: [{ type: 'text' as const, text }], isError });
async function report(tool: 'step' | 'tasks' | 'task', input: Record<string, unknown>): Promise<Reply> {
  try {
    const res = await fetch(`${url}/internal/report`, {
      method: 'POST', dispatcher,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ sessionId, tool, input }),
    });
    const body = (await res.json().catch(() => null)) as { ok?: boolean; text?: string; error?: string } | null;
    if (!res.ok || !body) return reply(`Agent Factory returned HTTP ${res.status}${body?.error ? `: ${body.error}` : ''}.`, true);
    return reply(body.text ?? '', body.ok !== true);
  } catch (err) {
    return reply(`Agent Factory is unreachable: ${(err as Error).message}`, true);
  }
}
server.tool('step', 'Agent Factory line: report a step of your current piece of work (brainstorm, spec, plan, build, finish). new:true opens a new piece of work.',
  { step: z.enum(['brainstorm', 'spec', 'plan', 'build', 'finish']), title: z.string().optional(), spec: z.union([z.string(), z.array(z.string())]).optional(), plan: z.string().optional(),
    outcome: z.enum(['merged', 'pr', 'released', 'kept']).optional(), new: z.boolean().optional() },
  async (a) => report('step', a));
server.tool('tasks', 'Agent Factory line: declare the task list of the current piece of work (call once when execution starts; again to change it).',
  { tasks: z.array(z.object({ id: z.string(), title: z.string() })) },
  async (a) => report('tasks', a));
server.tool('task', 'Agent Factory line: report one task moving to implement, review, fix or done.',
  { id: z.string(), state: z.enum(['implement', 'review', 'fix', 'done']), note: z.string().optional() },
  async (a) => report('task', a));
// Session spawn: hand work to child sessions. The daemon holds spawn until the user answers the approval card.
async function call(path: string, init: { method: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal }, errors: Record<number, string> = {}): Promise<Reply> {
  try {
    const res = await fetch(`${url}${path}`, {
      method: init.method, dispatcher, signal: init.signal,
      headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
    const text = await res.text();
    if (res.ok) return reply(text, false);
    if (errors[res.status]) return reply(errors[res.status]!, true);
    let detail = ''; try { detail = (JSON.parse(text) as { error?: string }).error ?? ''; } catch { /* not JSON */ }
    return reply(`Agent Factory returned HTTP ${res.status}${detail ? `: ${detail}` : ''}.`, true);
  } catch (err) {
    return reply(`Agent Factory is unreachable: ${(err as Error).message}`, true);
  }
}
server.tool('projects', 'List the projects a child session can be created in (id, name, path).', {},
  async () => call('/internal/projects', { method: 'GET' }));
server.tool('spawn_session', 'Create a child session in another project (or this one) and hand it a prompt. The user must approve; the call waits for the answer. The child sees nothing of this conversation.',
  { projectId: z.string(), prompt: z.string(), title: z.string().optional() },
  async ({ projectId, prompt, title }, extra) => call('/internal/spawn', { method: 'POST', signal: extra.signal, body: { sessionId, projectId, prompt, ...(title ? { title } : {}) } },
    { 403: 'The user declined to create this session.', 409: 'The approval card expired (this session was interrupted); call spawn_session again if it is still needed.' }));
server.tool('spawn_sessions', 'Batch version of spawn_session: propose several child sessions at once (2-10 rows). The user approves all rows on one card (and may untick some); the call waits for the answer. Returns which were created and which skipped. Children see nothing of this conversation.',
  { sessions: z.array(z.object({ projectId: z.string(), title: z.string(), prompt: z.string(), items: z.array(z.string()).optional(), vendor: z.enum(['claude', 'codex', 'opencode']).optional() })).min(2).max(10) },
  async ({ sessions }, extra) => call('/internal/spawn-batch', { method: 'POST', signal: extra.signal, body: { sessionId, sessions } },
    { 403: 'The user declined to create these sessions.', 409: 'The approval card expired (this session was interrupted); call spawn_sessions again if it is still needed.' }));
server.tool('children', 'List the child sessions you created (id, title, project, state).', {},
  async () => call(`/internal/children?sessionId=${encodeURIComponent(sessionId)}`, { method: 'GET' }));
server.tool('child_result', "Read one child session's state and its full last answer.", { sessionId: z.string() },
  async (a) => call(`/internal/child-result?sessionId=${encodeURIComponent(sessionId)}&childId=${encodeURIComponent(a.sessionId)}`, { method: 'GET' },
    { 403: 'That session is not a child of this session.' }));
await server.connect(new StdioServerTransport());
