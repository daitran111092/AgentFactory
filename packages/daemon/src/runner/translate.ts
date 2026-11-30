import type { AgentRef, AppEventBody, McpServerStatus } from '@af/shared';
import { FACTORY_MCP } from './projectMcp.ts';

type Block = { type: string; [k: string]: unknown };
export interface CliLine {
  type: string; subtype?: string; session_id?: string; parent_tool_use_id?: string | null; isMeta?: boolean;
  message?: { content?: string | Block[]; usage?: Record<string, unknown>; model?: string };
  /** assistant: the CLI's own error line carries e.g. 'authentication_failed'. */
  error?: string;
  usage?: Record<string, unknown>; modelUsage?: Record<string, { contextWindow?: number } | undefined>; total_cost_usd?: number; duration_ms?: number; duration_api_ms?: number; is_error?: boolean;
  /** system/init: [{ name, status, source }] */
  mcp_servers?: unknown;
  /** system/status */
  permissionMode?: string;
  /** control_response */
  response?: { subtype?: string; request_id?: string; response?: Record<string, unknown>; error?: string };
  /** result: final text (error message when is_error) */
  result?: unknown;
  /** rate_limit_event */
  rate_limit_info?: unknown;
  /** system/task_notification (a background task or agent stopped): the tool_use id it was launched by — the Agent call,
   *  or the SendMessage call that resumed it (absent when the CLI lost track of it) */
  tool_use_id?: string;
  /** system/task_notification: the task id — for an agent, its agentId */
  task_id?: string;
  status?: string;
  /** transcript file only — `queue-operation` (enqueue/remove of a queued command): the command text, e.g. a <task-notification> block */
  operation?: string;
  content?: unknown;
  /** transcript file only — `attachment`; type `queued_command` carries a queued command absorbed mid-turn in `prompt` */
  attachment?: { type?: string; prompt?: unknown };
}

const SPAWN_TOOLS = new Set(['Task', 'Agent']);
const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const NOISE_PREFIXES = ['<command-', '<local-command', '<system-reminder', 'Caveat:', '<user-prompt-submit-hook', '<task-notification'];
const ASYNC_LAUNCH = 'Async agent launched';
const NOTIFICATION = /<task-notification>([\s\S]*?)<\/task-notification>/g;
/** The Agent tool's result (launch or final report) names the agent: `agentId: a1b2…` — SendMessage addresses it by that id. */
const AGENT_ID = /\bagentId: ([\w-]+)/;
const RESUMED = /"resumedAgentId"\s*:\s*"([\w-]+)"/;

export function isNoiseText(text: string): boolean {
  const t = text.trimStart();
  return NOISE_PREFIXES.some((p) => t.startsWith(p));
}

export function summarize(content: unknown, max = 400): string {
  let s = '';
  if (typeof content === 'string') s = content;
  else if (Array.isArray(content)) s = content.map((c: any) => (c?.type === 'text' ? c.text : c?.type === 'image' ? '[image]' : '')).join('\n');
  s = s.trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}

const AUTH_PHRASES = ['Not logged in', 'Please run /login', 'OAuth token has expired', 'authentication_error', 'API Error: 401'];
/** The CLI's own login-expired line (`auth status` stays green meanwhile): a synthetic assistant message on the main
 *  thread, flagged authentication_failed or opening with a known phrase. A real-model reply quoting them never counts. */
export function isAuthFailureLine(line: CliLine): boolean {
  if (line.parent_tool_use_id || line.message?.model !== '<synthetic>') return false;
  if (line.error === 'authentication_failed') return true;
  return blocks(line).some((b) => {
    const t = b.type === 'text' && typeof b.text === 'string' ? b.text.trim() : '';
    return t.length > 0 && t.length <= 300 && AUTH_PHRASES.some((p) => t.startsWith(p));
  });
}
const num = (v: unknown) => (typeof v === 'number' ? v : 0);
const fullText = (content: unknown): string => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((c: any) => (c?.type === 'text' ? String(c.text) : '')).join('\n') : '');

function blocks(line: CliLine): Block[] {
  const c = line.message?.content;
  if (typeof c === 'string') return [{ type: 'text', text: c }];
  return Array.isArray(c) ? c : [];
}

export class StreamTranslator {
  private toolOwner = new Map<string, AgentRef>();
  private subagents = new Set<string>();
  /** Background spawns: launched (tool_result says so) but finished only by their task-notification. */
  private background = new Set<string>();
  /** Every spawn seen (Agent tool_use id → how it was spawned): a resumed agent is re-spawned with the same identity. */
  private spawns = new Map<string, { parentRef: AgentRef; kind: string; description: string }>();
  /** Spawns that ended (finish emitted) — only a SendMessage resume makes them run again. */
  private ended = new Set<string>();
  /** agentId (from the Agent tool_result) → its Agent tool_use id. */
  private agentIds = new Map<string, string>();
  /** SendMessage tool_use ids → the agentId they address (a resumed run's notification may carry this id). */
  private sends = new Map<string, string>();
  /** Spawns a SendMessage call addresses whose result is not seen yet: a line of theirs in between is the resumed run. */
  private resuming = new Set<string>();
  /** JSON of the last reported MCP list — init may repeat per turn; only a change is emitted. */
  private lastMcp = '[]';
  /** <task-notification> blocks already applied: a transcript stores one notification several times (enqueue, attachment,
   *  remove, user line) — a late copy must not end a run that was resumed in between. */
  private applied = new Set<string>();

  constructor(private sessionId: string, private opts: { emitUserText?: boolean } = {}) {}

  agentRefOf(toolUseId: string): AgentRef { return this.toolOwner.get(toolUseId) ?? 'main'; }

  private finish(id: string, out: AppEventBody[]) {
    this.subagents.delete(id);
    this.background.delete(id);
    this.ended.add(id);
    out.push({ t: 'agent.finished', sessionId: this.sessionId, agentRef: `sub:${id}` });
  }

  /** A finished subagent runs again (resumed by SendMessage): same ref, running, ended by its next notification. */
  private respawn(id: string, out: AppEventBody[]) {
    const s = this.spawns.get(id);
    if (!s || !this.ended.delete(id)) return;
    this.subagents.add(id);
    this.background.add(id);
    out.push({ t: 'agent.spawned', sessionId: this.sessionId, agentRef: `sub:${id}`, ...s });
  }

  /** The background spawn a notification is about: its Agent id, the resuming SendMessage id, or its agentId (task id). */
  private notified(toolUseId: string | undefined, taskId: string | undefined): string | undefined {
    for (const id of [toolUseId, toolUseId && this.agentIds.get(this.sends.get(toolUseId) ?? ''), taskId && this.agentIds.get(taskId)]) {
      if (id && this.background.has(id)) return id;
    }
    return undefined;
  }

  /** Every `<task-notification>` block in a text ends the background spawn it names — each distinct block once. */
  private notifications(text: string, out: AppEventBody[]) {
    for (const [, body] of text.matchAll(NOTIFICATION)) {
      if (this.applied.has(body)) continue;
      this.applied.add(body);
      const tag = (name: string) => new RegExp(`<${name}>\\s*([^<\\s]+)\\s*</${name}>`).exec(body)?.[1];
      const id = /<status>/.test(body) ? this.notified(tag('tool-use-id'), tag('task-id')) : undefined;
      if (id) this.finish(id, out);
    }
  }

  /** End of a transcript that nobody is running any more: whatever is still running ended with the session. */
  finishRunning(): AppEventBody[] {
    const out: AppEventBody[] = [];
    for (const id of [...this.subagents]) this.finish(id, out);
    return out;
  }

  translate(line: CliLine): AppEventBody[] {
    const sid = this.sessionId;
    const agentRef: AgentRef = line.parent_tool_use_id ? `sub:${line.parent_tool_use_id}` : 'main';
    const out: AppEventBody[] = [];
    // A late line of an ended subagent is not a new run (a stream may deliver it after the Agent result) — unless a
    // SendMessage to that agent is under way and its result has not arrived yet.
    if (line.parent_tool_use_id && line.type !== 'system' && this.resuming.delete(line.parent_tool_use_id)) this.respawn(line.parent_tool_use_id, out);

    if (line.type === 'system' && line.subtype === 'init' && line.session_id) {
      out.push({ t: 'session.claudeId', sessionId: sid, claudeSessionId: line.session_id });
      if (Array.isArray(line.mcp_servers)) {
        const servers: McpServerStatus[] = line.mcp_servers
          .filter((m: any) => typeof m?.name === 'string' && typeof m?.status === 'string' && m.name !== FACTORY_MCP)
          .map((m: any) => ({ name: m.name, status: m.status }));
        const key = JSON.stringify(servers);
        if (key !== this.lastMcp) { this.lastMcp = key; out.push({ t: 'session.mcp', sessionId: sid, servers }); }
      }
    } else if (line.type === 'system' && line.subtype === 'task_notification') {
      // CLI 2.x reports a background agent's end as this system line; the <task-notification> text only goes to the model.
      const id = this.notified(line.tool_use_id, line.task_id);
      if (id) this.finish(id, out);
    } else if (line.type === 'system' && line.subtype === 'compact_boundary') {
      out.push({ t: 'session.compacted', sessionId: sid });
    } else if (line.type === 'conversation_reset') {
      out.push({ t: 'session.cleared', sessionId: sid });
    } else if (line.type === 'assistant') {
      const u = line.message?.usage;
      if (!line.parent_tool_use_id && u && [u.input_tokens, u.cache_creation_input_tokens, u.cache_read_input_tokens].some((v) => typeof v === 'number')) {
        const cached = num(u.cache_creation_input_tokens) + num(u.cache_read_input_tokens);
        out.push({ t: 'session.context', sessionId: sid, used: num(u.input_tokens) + cached, cached });
      }
      if (isAuthFailureLine(line)) out.push({ t: 'session.authFailed', sessionId: sid });
      for (const b of blocks(line)) {
        if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
          out.push({ t: 'message.assistant', sessionId: sid, agentRef, text: b.text });
        } else if (b.type === 'tool_use') {
          const id = String(b.id);
          const name = String(b.name);
          const input = (b.input ?? {}) as Record<string, unknown>;
          this.toolOwner.set(id, agentRef);
          if (name === 'SendMessage' && typeof input.to === 'string') {
            this.sends.set(id, input.to);
            const to = this.agentIds.get(input.to);
            if (to) this.resuming.add(to);
          }
          out.push({ t: 'tool.called', sessionId: sid, agentRef, toolUseId: id, name, input });
          if (SPAWN_TOOLS.has(name)) {
            this.subagents.add(id);
            if (input.run_in_background === true) this.background.add(id);
            const spawn = { parentRef: agentRef, kind: String(input.subagent_type ?? 'general-purpose'), description: String(input.description ?? '') };
            this.spawns.set(id, spawn);
            out.push({ t: 'agent.spawned', sessionId: sid, agentRef: `sub:${id}`, ...spawn });
          }
          const path = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : null;
          if (FILE_TOOLS.has(name) && path) out.push({ t: 'files.touched', sessionId: sid, agentRef, paths: [path] });
        }
      }
    } else if (line.type === 'user') {
      const bs = blocks(line);
      for (const b of bs) {
        if (b.type !== 'tool_result') continue;
        const id = String(b.tool_use_id);
        out.push({ t: 'tool.result', sessionId: sid, agentRef: this.toolOwner.get(id) ?? agentRef, toolUseId: id, ok: b.is_error !== true, summary: summarize(b.content) });
        if (this.sends.has(id)) {
          this.resuming.delete(this.agentIds.get(this.sends.get(id)!) ?? '');
          const resumed = b.is_error === true ? undefined : RESUMED.exec(fullText(b.content))?.[1];
          const spawn = resumed && this.agentIds.get(resumed);
          if (spawn) this.respawn(spawn, out);
          continue;
        }
        if (!this.subagents.has(id)) continue;
        const aid = AGENT_ID.exec(fullText(b.content))?.[1];
        if (aid) this.agentIds.set(aid, id);
        if (this.background.has(id) || summarize(b.content).startsWith(ASYNC_LAUNCH)) { this.background.add(id); continue; }
        this.finish(id, out);
      }
      if (!line.parent_tool_use_id) {
        this.notifications(bs.filter((b) => b.type === 'text').map((b) => String(b.text)).join('\n'), out);
      }
      if (this.opts.emitUserText && !line.isMeta && !line.parent_tool_use_id) {
        const text = bs.filter((b) => b.type === 'text').map((b) => String(b.text)).join('\n').trim();
        if (text && !isNoiseText(text)) out.push({ t: 'message.user', sessionId: sid, text, imageCount: bs.filter((b) => b.type === 'image').length });
      }
    } else if (line.type === 'queue-operation') {
      // Transcript file: the CLI queues a notification here first; it reaches the model later (or is absorbed mid-turn).
      if (typeof line.content === 'string') this.notifications(line.content, out);
    } else if (line.type === 'attachment') {
      if (line.attachment?.type === 'queued_command') this.notifications(fullText(line.attachment.prompt), out);
    } else if (line.type === 'result') {
      const u = line.usage ?? {};
      const windows = Object.values(line.modelUsage ?? {}).map((m) => num(m?.contextWindow)).filter((w) => w > 0);
      if (windows.length) out.push({ t: 'session.context', sessionId: sid, window: Math.max(...windows) });
      out.push({ t: 'turn.finished', sessionId: sid,
        usage: { input: num(u.input_tokens), output: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens) },
        costUsd: typeof line.total_cost_usd === 'number' ? line.total_cost_usd : null,
        durationMs: num(line.duration_ms), isError: line.is_error === true,
        ...(num(line.duration_api_ms) > 0 ? { apiDurationMs: num(line.duration_api_ms) } : {}) });
    }
    return out;
  }
}
