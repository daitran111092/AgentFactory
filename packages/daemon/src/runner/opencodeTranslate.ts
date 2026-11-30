import type { AppEventBody, RunnerEvent, Usage } from '@af/shared';

const TAIL = 2000;
const num = (n: unknown, fallback = 0) => (typeof n === 'number' && Number.isFinite(n) ? n : fallback);
const zero = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const tail = (s: string) => (s.length > TAIL ? s.slice(-TAIL) : s);

/** Path keys OpenCode tools put in `rawInput` (edit/write/read/delete). */
const PATH_KEYS = ['filePath', 'file_path', 'path', 'notebook_path'];
const PATH_KINDS = new Set(['edit', 'delete', 'move']);

function pathsOf(kind: unknown, input: Record<string, unknown>): string[] {
  const paths = new Set<string>();
  if (PATH_KINDS.has(String(kind))) for (const k of PATH_KEYS) { const v = input[k]; if (typeof v === 'string' && v) paths.add(v); }
  for (const k of ['paths', 'files']) {
    const v = input[k];
    if (Array.isArray(v)) for (const p of v) if (typeof p === 'string' && p) paths.add(p);
  }
  return [...paths];
}

/** Text carried by an ACP tool update: `content: [{ type:'content', content:{ type:'text', text } }]`. */
function summaryOf(u: any): string {
  const parts: string[] = [];
  for (const c of Array.isArray(u?.content) ? u.content : []) {
    if (typeof c?.content?.text === 'string') parts.push(c.content.text);
    else if (typeof c?.text === 'string') parts.push(c.text);
  }
  if (!parts.length) {
    const out = u?.rawOutput;
    if (typeof out === 'string') parts.push(out);
    else if (out && typeof out === 'object') {
      for (const k of ['output', 'stdout', 'text', 'error', 'message']) if (typeof (out as any)[k] === 'string') parts.push((out as any)[k]);
    }
  }
  return tail(parts.join('\n').trim());
}

interface ToolState { name: string; kind: string; input: Record<string, unknown>; paths: string[]; emitted: boolean }
interface PendingTurn { usage: Usage; durationMs: number; isError: boolean; costUsd: number | null }

/** Pure mapping of ACP `session/update` notifications to Agent Factory runner events. OpenCode has no subagents
 *  in the ACP stream, so agentRef is always 'main'. Assistant text is buffered per message and flushed when a
 *  tool call starts, a new message begins, or the turn ends — the app renders one bubble per message. */
export class OpencodeTranslator {
  private text = '';
  private messageKey: string | null = null;
  private tools = new Map<string, ToolState>();
  private costTotal = 0;
  private costEmitted = 0;

  constructor(private sessionId: string) {}

  translate(update: any): RunnerEvent[] {
    switch (update?.sessionUpdate) {
      case 'agent_message_chunk': return this.chunk(update);
      case 'tool_call': return this.toolCall(update);
      case 'tool_call_update': return this.toolUpdate(update);
      case 'usage_update': return this.usage(update);
      default: return [];
    }
  }

  private chunk(u: any): RunnerEvent[] {
    const text = typeof u?.content?.text === 'string' ? u.content.text : '';
    if (!text) return [];
    const key = typeof u.messageId === 'string' ? u.messageId : 'message';
    if (this.messageKey !== null && this.messageKey !== key) this.flush();
    this.messageKey = key;
    this.text += text;
    return [];
  }

  private toolCall(u: any): RunnerEvent[] {
    const id = typeof u?.toolCallId === 'string' ? u.toolCallId : '';
    if (!id) return [];
    const kind = String(u.kind ?? 'other');
    const input = obj(u.rawInput);
    this.tools.set(id, { name: String(u.name ?? u.title ?? kind), kind, input, paths: pathsOf(kind, input), emitted: false });
    return this.flush();
  }

  private toolUpdate(u: any): RunnerEvent[] {
    const id = typeof u?.toolCallId === 'string' ? u.toolCallId : '';
    if (!id) return [];
    const prev = this.tools.get(id);
    const kind = String(u.kind ?? prev?.kind ?? 'other');
    const input = { ...(prev?.input ?? {}), ...obj(u.rawInput) };
    const st: ToolState = {
      name: String(u.name ?? prev?.name ?? u.title ?? kind), kind, input,
      paths: [...new Set([...(prev?.paths ?? []), ...pathsOf(kind, obj(u.rawInput))])], emitted: prev?.emitted ?? false,
    };
    this.tools.set(id, st);
    const out: RunnerEvent[] = [...this.flush()];
    if (!st.emitted) {
      st.emitted = true;
      out.push(this.called(id, st.name, st.input));
      if (st.paths.length) out.push(this.ev({ t: 'files.touched', sessionId: this.sessionId, agentRef: 'main', paths: st.paths }));
    }
    if (u.status === 'completed' || u.status === 'failed') {
      const exit = num((u.rawOutput as any)?.metadata?.exit, 0);
      const ok = u.status === 'completed' && exit === 0 && !(u.rawOutput as any)?.error;
      out.push(this.result(id, ok, summaryOf(u) || String(u.title ?? '')));
      this.tools.delete(id);
    }
    return out;
  }

  private usage(u: any): RunnerEvent[] {
    if (typeof u?.cost?.amount === 'number' && Number.isFinite(u.cost.amount)) this.costTotal = u.cost.amount;
    const used = typeof u?.used === 'number' ? u.used : undefined;
    const window = typeof u?.size === 'number' ? u.size : undefined;
    if (used === undefined && window === undefined) return [];
    return [this.ev({ t: 'session.context', sessionId: this.sessionId, ...(used !== undefined ? { used } : {}), ...(window !== undefined ? { window } : {}) })];
  }

  /** Any assistant text not yet emitted (a new message starts, a tool runs, or the turn ends). */
  flush(): RunnerEvent[] {
    const text = this.text.trim();
    this.text = '';
    this.messageKey = null;
    return text ? [this.ev({ t: 'message.assistant', sessionId: this.sessionId, agentRef: 'main', text })] : [];
  }

  /** End of one prompt: flush text, close any tool that never got its final update, then turn.finished. */
  finishTurn(t: PendingTurn): RunnerEvent[] {
    const out = [...this.flush()];
    for (const [id, s] of this.tools) if (!s.emitted) {
      out.push(this.called(id, s.name, s.input));
      if (s.paths.length) out.push(this.ev({ t: 'files.touched', sessionId: this.sessionId, agentRef: 'main', paths: s.paths }));
    }
    this.tools.clear();
    const delta = this.costTotal - this.costEmitted;
    this.costEmitted = this.costTotal;
    const cost = delta > 0 ? delta : null;
    out.push(this.ev({ t: 'turn.finished', sessionId: this.sessionId, usage: t.usage, costUsd: cost, durationMs: t.durationMs, isError: t.isError }));
    return out;
  }

  /** A prompt was rejected before/while running: show why and settle the turn. */
  warning(message: string, durationMs: number): RunnerEvent[] {
    return [
      this.ev({ t: 'message.assistant', sessionId: this.sessionId, agentRef: 'main', text: `⚠ ${message || 'OpenCode turn failed'}` }),
      this.ev({ t: 'turn.finished', sessionId: this.sessionId, usage: zero(), costUsd: null, durationMs, isError: true }),
    ];
  }

  /** The app's stored mode/effort is applied to the ACP session, not echoed back (OpenCode's own mode ids are
   *  build/plan, which are not the app's permission modes). */
  private called(toolUseId: string, name: string, input: Record<string, unknown>): RunnerEvent {
    return this.ev({ t: 'tool.called', sessionId: this.sessionId, agentRef: 'main', toolUseId, name, input });
  }
  private result(toolUseId: string, ok: boolean, summary: string): RunnerEvent {
    return this.ev({ t: 'tool.result', sessionId: this.sessionId, agentRef: 'main', toolUseId, ok, summary });
  }
  private ev(body: AppEventBody): RunnerEvent { return { kind: 'event', body }; }
}

/** `session/prompt` result.usage → the app's per-turn Usage. */
export function usageOf(result: any): Usage {
  const u = result?.usage ?? {};
  return { input: num(u.inputTokens), output: num(u.outputTokens), cacheRead: num(u.cachedReadTokens), cacheWrite: 0 };
}
