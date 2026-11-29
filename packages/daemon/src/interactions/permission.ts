import type { AgentRef, InteractionAnswer, InteractionPayload, QuestionItem } from '@af/shared';
import type { Repo } from '../store/repo.ts';
import type { Broker } from './broker.ts';
import { addAllowRule, ruleFor } from './rules.ts';

export interface PermissionRequest { sessionId: string; toolName: string; input: Record<string, unknown>; toolUseId: string | null }
export type CliPermissionResponse = { behavior: 'allow'; updatedInput: Record<string, unknown> } | { behavior: 'deny'; message: string };

interface Deps {
  repo: Repo; broker: Broker;
  onWaiting: (sessionId: string, waiting: boolean) => void;
  agentRefOf: (sessionId: string, toolUseId: string | null) => AgentRef;
}

export function parseQuestions(input: Record<string, unknown>): QuestionItem[] {
  const qs = Array.isArray(input.questions) ? input.questions : [];
  return qs.map((q: any) => ({
    question: String(q?.question ?? ''),
    header: typeof q?.header === 'string' ? q.header : undefined,
    multiSelect: q?.multiSelect === true,
    options: Array.isArray(q?.options) ? q.options.map((o: any) => ({ label: String(o?.label ?? ''), description: typeof o?.description === 'string' ? o.description : undefined })) : [],
  }));
}

export class PermissionService {
  constructor(private d: Deps) {}

  /** Claude CLI path (`--permission-prompt-tool`): `ask()` + `toCliResponse()`. */
  async handle(req: PermissionRequest, signal?: AbortSignal): Promise<CliPermissionResponse> {
    const s = this.d.repo.getSession(req.sessionId);
    if (!s) return { behavior: 'deny', message: 'Unknown Agent Factory session.' };
    const a = await this.ask(req, signal);
    return a ? toCliResponse(req, a, s.cwd) : { behavior: 'deny', message: 'The session was stopped before the user answered.' };
  }

  /** Raises the approval card and waits for the user. null = unknown session, or stopped before an answer.
   *  `signal` aborts when the caller (MCP bridge / Codex runner) gives up; the prompt is then expired. */
  async ask(req: PermissionRequest, signal?: AbortSignal): Promise<InteractionAnswer | null> {
    const s = this.d.repo.getSession(req.sessionId);
    if (!s) return null;
    // Reported line: the session's own progress reports never prompt (spec reported-line §5).
    if (req.toolName.startsWith('mcp__factory__')) return { kind: 'permission', decision: 'allow' };
    const payload: InteractionPayload = req.toolName === 'AskUserQuestion'
      ? { kind: 'question', questions: parseQuestions(req.input), input: req.input, toolUseId: req.toolUseId }
      : { kind: 'permission', toolName: req.toolName, input: req.input, toolUseId: req.toolUseId };
    const { interaction, answer } = this.d.broker.request({ projectId: s.projectId, sessionId: s.id, agentRef: this.d.agentRefOf(s.id, req.toolUseId), payload });
    const onAbort = () => this.d.broker.expire(interaction.id);
    if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort, { once: true });
    this.d.onWaiting(s.id, true);
    try {
      return await answer;
    } catch {
      return null;
    } finally {
      signal?.removeEventListener('abort', onAbort);
      this.d.onWaiting(s.id, false);
    }
  }
}

export function toCliResponse(req: PermissionRequest, a: InteractionAnswer, cwd: string): CliPermissionResponse {
  if (a.kind === 'question') return { behavior: 'allow', updatedInput: { ...req.input, answers: a.answers } };
  if (a.kind === 'permission') {
    if (a.decision === 'deny') return { behavior: 'deny', message: a.message?.trim() || 'The user denied this action.' };
    if (a.decision === 'allow_always') addAllowRule(cwd, ruleFor(req.toolName, req.input));
    return { behavior: 'allow', updatedInput: req.input };
  }
  return { behavior: 'deny', message: 'Unsupported answer type.' };
}
