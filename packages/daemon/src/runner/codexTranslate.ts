import type { AppEventBody, RunnerEvent, Usage } from '@af/shared';
import { parseCodexRateLimits } from '../accounts/codex.ts';
import { LIMIT_TEXT } from '../accounts/rateLimit.ts';

/** One `codex app-server` notification (JSON-RPC message without an id). */
export interface CodexMessage { method: string; params: any }

const TAIL = 2000;
const tail = (s: unknown) => (typeof s === 'string' ? s.slice(-TAIL) : '');
const num = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? n : 0);
const zero = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

/** Pure mapping of Codex notifications to Agent Factory runner events (spec codex-sessions §5). Codex has no subagents: agentRef is always 'main'. */
export class CodexTranslator {
  private usage = zero();
  private edits = new Map<string, Record<string, unknown>>();

  constructor(private sessionId: string) {}

  /** The `Edit` input of a fileChange item seen in `item/started` — the approval card shows it. */
  editInputOf(itemId: string): Record<string, unknown> | null { return this.edits.get(itemId) ?? null; }

  translate(msg: CodexMessage): RunnerEvent[] {
    const p = msg.params ?? {};
    switch (msg.method) {
      case 'item/started': return this.started(p.item);
      case 'item/completed': return this.completed(p.item);
      case 'thread/tokenUsage/updated': {
        const last = p.tokenUsage?.last ?? {};
        this.usage.input += num(last.inputTokens);
        this.usage.output += num(last.outputTokens);
        this.usage.cacheRead += num(last.cachedInputTokens);
        const window = p.tokenUsage?.modelContextWindow ?? p.modelContextWindow;
        return [this.ev({ t: 'session.context', sessionId: this.sessionId, used: num(last.inputTokens),
          ...(typeof window === 'number' ? { window } : {}) })];
      }
      case 'turn/completed': {
        const turn = p.turn ?? {};
        const out: RunnerEvent[] = [];
        const error = typeof turn.error?.message === 'string' ? turn.error.message : '';
        if (turn.status === 'failed' && LIMIT_TEXT.test(error)) {
          out.push({ kind: 'rateLimit', info: { status: 'rejected', window: null, resetsAt: null, fiveHour: null, week: null } });
        } else if (turn.status === 'failed') {
          out.push(this.warning(error));                  // a failure that is not a limit: show why in the chat
        }
        out.push(this.ev({ t: 'turn.finished', sessionId: this.sessionId, usage: this.usage, costUsd: null,
          durationMs: num(turn.durationMs), isError: turn.status === 'failed' }));
        this.usage = zero();
        return out;
      }
      case 'account/rateLimits/updated': {
        const info = parseCodexRateLimits(p);
        return info ? [{ kind: 'rateLimit', info }] : [];
      }
      default: return [];
    }
  }

  private started(item: any): RunnerEvent[] {
    if (!item || typeof item.id !== 'string') return [];
    switch (item.type) {
      case 'commandExecution': return [this.called(item.id, 'Bash', { command: item.command, cwd: item.cwd })];
      case 'fileChange': {
        const changes = Array.isArray(item.changes) ? item.changes : [];
        const input = { file_path: changes[0]?.path ?? '', changes };
        this.edits.set(item.id, input);
        return [this.called(item.id, 'Edit', input)];
      }
      case 'mcpToolCall': return [this.called(item.id, `mcp__${item.server}__${item.tool}`,
        item.arguments && typeof item.arguments === 'object' ? item.arguments : {})];
      case 'webSearch': return [this.called(item.id, 'WebSearch', { query: item.query ?? '' })];
      default: return [];
    }
  }

  private completed(item: any): RunnerEvent[] {
    if (!item || typeof item.id !== 'string') return [];
    switch (item.type) {
      case 'agentMessage':
        return typeof item.text === 'string' && item.text
          ? [this.ev({ t: 'message.assistant', sessionId: this.sessionId, agentRef: 'main', text: item.text })] : [];
      case 'commandExecution': return [this.result(item.id, item.exitCode === 0, tail(item.aggregatedOutput))];
      case 'fileChange': {
        this.edits.delete(item.id);
        const paths: string[] = (Array.isArray(item.changes) ? item.changes : []).map((c: any) => c?.path).filter((x: unknown) => typeof x === 'string');
        const ok = item.status === 'completed';
        const out = [this.result(item.id, ok, paths.join('\n'))];
        if (ok && paths.length) out.push(this.ev({ t: 'files.touched', sessionId: this.sessionId, agentRef: 'main', paths }));
        return out;
      }
      case 'mcpToolCall': {
        const ok = item.status === 'completed' && !item.error;
        const text = item.error?.message ?? (Array.isArray(item.result?.content)
          ? item.result.content.map((c: any) => (typeof c?.text === 'string' ? c.text : '')).join('\n') : '');
        return [this.result(item.id, ok, tail(text))];
      }
      case 'webSearch': return [this.result(item.id, true, tail(item.query))];
      default: return [];
    }
  }

  /** `turn/start` itself was rejected: no turn ran, but the session must still leave `running`. */
  turnRejected(message: string): RunnerEvent[] {
    this.usage = zero();
    return [this.warning(message),
      this.ev({ t: 'turn.finished', sessionId: this.sessionId, usage: zero(), costUsd: null, durationMs: 0, isError: true })];
  }

  private warning(message: string): RunnerEvent {
    return this.ev({ t: 'message.assistant', sessionId: this.sessionId, agentRef: 'main', text: `⚠ ${message || 'Codex turn failed'}` });
  }
  private called(toolUseId: string, name: string, input: Record<string, unknown>): RunnerEvent {
    return this.ev({ t: 'tool.called', sessionId: this.sessionId, agentRef: 'main', toolUseId, name, input });
  }
  private result(toolUseId: string, ok: boolean, summary: string): RunnerEvent {
    return this.ev({ t: 'tool.result', sessionId: this.sessionId, agentRef: 'main', toolUseId, ok, summary });
  }
  private ev(body: AppEventBody): RunnerEvent { return { kind: 'event', body }; }
}
