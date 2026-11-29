import { describe, it, expect } from 'vitest';
import type { RunnerEvent } from '@af/shared';
import { CodexTranslator } from '../src/runner/codexTranslate.ts';

const ctx = { threadId: 'th-1', turnId: 'turn-1' };
const started = (item: Record<string, unknown>) => ({ method: 'item/started', params: { ...ctx, item } });
const completed = (item: Record<string, unknown>) => ({ method: 'item/completed', params: { ...ctx, item } });
const ev = (body: Record<string, unknown>): RunnerEvent => ({ kind: 'event', body: { sessionId: 's1', ...body } as any });
const usage = (i: number, c: number, o: number) => ({ inputTokens: i, cachedInputTokens: c, outputTokens: o, reasoningOutputTokens: 0, totalTokens: i + o });
const turnDone = (status: string, extra: Record<string, unknown> = {}) =>
  ({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 'turn-1', items: [], status, error: null, durationMs: 1234, ...extra } } });

describe('CodexTranslator', () => {
  it('agentMessage completed → message.assistant (main); started → nothing', () => {
    const tr = new CodexTranslator('s1');
    expect(tr.translate(started({ type: 'agentMessage', id: 'm1', text: '', phase: 'final_answer' }))).toEqual([]);
    expect(tr.translate(completed({ type: 'agentMessage', id: 'm1', text: 'Xong rồi', phase: 'final_answer' })))
      .toEqual([ev({ t: 'message.assistant', agentRef: 'main', text: 'Xong rồi' })]);
  });

  it('commandExecution started → tool.called Bash {command, cwd}', () => {
    const tr = new CodexTranslator('s1');
    expect(tr.translate(started({ type: 'commandExecution', id: 'c1', command: '/bin/zsh -lc ls', cwd: '/p', status: 'inProgress', exitCode: null, aggregatedOutput: null })))
      .toEqual([ev({ t: 'tool.called', agentRef: 'main', toolUseId: 'c1', name: 'Bash', input: { command: '/bin/zsh -lc ls', cwd: '/p' } })]);
  });

  it('commandExecution completed exit 0 → ok tool.result with the output', () => {
    const tr = new CodexTranslator('s1');
    expect(tr.translate(completed({ type: 'commandExecution', id: 'c1', command: 'ls', cwd: '/p', status: 'completed', exitCode: 0, aggregatedOutput: 'a.txt\n' })))
      .toEqual([ev({ t: 'tool.result', agentRef: 'main', toolUseId: 'c1', ok: true, summary: 'a.txt\n' })]);
  });

  it('commandExecution completed exit 1 → failed tool.result with the last 2 000 chars', () => {
    const tr = new CodexTranslator('s1');
    const out = 'x'.repeat(500) + 'y'.repeat(2000);
    const [e] = tr.translate(completed({ type: 'commandExecution', id: 'c2', command: 'false', cwd: '/p', status: 'failed', exitCode: 1, aggregatedOutput: out }));
    expect(e).toEqual(ev({ t: 'tool.result', agentRef: 'main', toolUseId: 'c2', ok: false, summary: 'y'.repeat(2000) }));
  });

  it('fileChange → tool.called Edit, tool.result + files.touched; remembers the input for the approval card', () => {
    const tr = new CodexTranslator('s1');
    const changes = [{ path: '/p/b.txt', kind: { type: 'add' }, diff: '+hi\n' }];
    expect(tr.translate(started({ type: 'fileChange', id: 'f1', changes, status: 'inProgress' })))
      .toEqual([ev({ t: 'tool.called', agentRef: 'main', toolUseId: 'f1', name: 'Edit', input: { file_path: '/p/b.txt', changes } })]);
    expect(tr.editInputOf('f1')).toEqual({ file_path: '/p/b.txt', changes });
    expect(tr.editInputOf('nope')).toBeNull();
    expect(tr.translate(completed({ type: 'fileChange', id: 'f1', changes, status: 'completed' }))).toEqual([
      ev({ t: 'tool.result', agentRef: 'main', toolUseId: 'f1', ok: true, summary: '/p/b.txt' }),
      ev({ t: 'files.touched', agentRef: 'main', paths: ['/p/b.txt'] }),
    ]);
  });

  it('declined fileChange → failed tool.result, no files.touched', () => {
    const tr = new CodexTranslator('s1');
    const changes = [{ path: '/p/b.txt', kind: { type: 'add' }, diff: '+hi\n' }];
    expect(tr.translate(completed({ type: 'fileChange', id: 'f1', changes, status: 'declined' })))
      .toEqual([ev({ t: 'tool.result', agentRef: 'main', toolUseId: 'f1', ok: false, summary: '/p/b.txt' })]);
  });

  it('mcpToolCall → mcp__<server>__<tool>; webSearch → WebSearch; completed → tool.result', () => {
    const tr = new CodexTranslator('s1');
    expect(tr.translate(started({ type: 'mcpToolCall', id: 'x1', server: 'jira', tool: 'get_issue', arguments: { key: 'A-1' }, status: 'inProgress' })))
      .toEqual([ev({ t: 'tool.called', agentRef: 'main', toolUseId: 'x1', name: 'mcp__jira__get_issue', input: { key: 'A-1' } })]);
    expect(tr.translate(completed({ type: 'mcpToolCall', id: 'x1', server: 'jira', tool: 'get_issue', arguments: { key: 'A-1' }, status: 'completed',
      result: { content: [{ type: 'text', text: 'issue body' }] }, error: null })))
      .toEqual([ev({ t: 'tool.result', agentRef: 'main', toolUseId: 'x1', ok: true, summary: 'issue body' })]);
    expect(tr.translate(completed({ type: 'mcpToolCall', id: 'x2', server: 'jira', tool: 'get_issue', arguments: {}, status: 'failed', result: null, error: { message: 'boom' } })))
      .toEqual([ev({ t: 'tool.result', agentRef: 'main', toolUseId: 'x2', ok: false, summary: 'boom' })]);
    expect(tr.translate(started({ type: 'webSearch', id: 'w1', query: 'codex app-server' })))
      .toEqual([ev({ t: 'tool.called', agentRef: 'main', toolUseId: 'w1', name: 'WebSearch', input: { query: 'codex app-server' } })]);
    expect(tr.translate(completed({ type: 'webSearch', id: 'w1', query: 'codex app-server' })))
      .toEqual([ev({ t: 'tool.result', agentRef: 'main', toolUseId: 'w1', ok: true, summary: 'codex app-server' })]);
  });

  it('reasoning and userMessage → nothing', () => {
    const tr = new CodexTranslator('s1');
    expect(tr.translate(started({ type: 'reasoning', id: 'r1', summary: [], content: [] }))).toEqual([]);
    expect(tr.translate(completed({ type: 'reasoning', id: 'r1', summary: ['thinking'], content: [] }))).toEqual([]);
    expect(tr.translate(started({ type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'hi' }] }))).toEqual([]);
    expect(tr.translate(completed({ type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'hi' }] }))).toEqual([]);
  });

  it('tokenUsage → session.context used = last.inputTokens (window only when given)', () => {
    const tr = new CodexTranslator('s1');
    expect(tr.translate({ method: 'thread/tokenUsage/updated', params: { ...ctx, tokenUsage: { total: usage(900, 0, 50), last: usage(300, 100, 20) } } }))
      .toEqual([ev({ t: 'session.context', used: 300 })]);
    expect(tr.translate({ method: 'thread/tokenUsage/updated', params: { ...ctx, tokenUsage: { total: usage(900, 0, 50), last: usage(400, 0, 5), modelContextWindow: 258400 } } }))
      .toEqual([ev({ t: 'session.context', used: 400, window: 258400 })]);
  });

  it('turn/completed completed → turn.finished with the summed per-call usage, then resets it', () => {
    const tr = new CodexTranslator('s1');
    tr.translate({ method: 'thread/tokenUsage/updated', params: { ...ctx, tokenUsage: { total: usage(0, 0, 0), last: usage(300, 100, 20) } } });
    tr.translate({ method: 'thread/tokenUsage/updated', params: { ...ctx, tokenUsage: { total: usage(0, 0, 0), last: usage(400, 50, 30) } } });
    expect(tr.translate(turnDone('completed'))).toEqual([ev({ t: 'turn.finished',
      usage: { input: 700, output: 50, cacheRead: 150, cacheWrite: 0 }, costUsd: null, durationMs: 1234, isError: false })]);
    expect(tr.translate(turnDone('completed', { durationMs: undefined }))).toEqual([ev({ t: 'turn.finished',
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: null, durationMs: 0, isError: false })]);
  });

  it('turn/completed interrupted → isError false; failed → isError true', () => {
    const tr = new CodexTranslator('s1');
    expect(tr.translate(turnDone('interrupted'))).toMatchObject([{ kind: 'event', body: { t: 'turn.finished', isError: false } }]);
    expect(tr.translate(turnDone('failed', { error: { message: 'stream disconnected' } }))).toMatchObject([
      { kind: 'event', body: { t: 'message.assistant', agentRef: 'main', text: '⚠ stream disconnected' } },
      { kind: 'event', body: { t: 'turn.finished', isError: true } }]);
  });

  it('turnRejected → ⚠ note then turn.finished isError with zero usage', () => {
    const tr = new CodexTranslator('s1');
    expect(tr.turnRejected('model overloaded')).toEqual([
      ev({ t: 'message.assistant', agentRef: 'main', text: '⚠ model overloaded' }),
      ev({ t: 'turn.finished', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: null, durationMs: 0, isError: true }),
    ]);
  });

  it('failed with a usage-limit error → rateLimit rejected, then turn.finished', () => {
    const tr = new CodexTranslator('s1');
    const out = tr.translate(turnDone('failed', { error: { message: "You've hit your usage limit. Try again later." } }));
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({ kind: 'rateLimit', info: { status: 'rejected', window: null, resetsAt: null, fiveHour: null, week: null } });
    expect(out[1]).toMatchObject({ kind: 'event', body: { t: 'turn.finished', isError: true } });
  });

  it('account/rateLimits/updated → rateLimit allowed with fiveHour / week', () => {
    const tr = new CodexTranslator('s1');
    const [e] = tr.translate({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex',
      primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1_800_000_000 },
      secondary: { usedPercent: 7, windowDurationMins: 10080, resetsAt: 1_800_500_000 } } } });
    expect(e).toEqual({ kind: 'rateLimit', info: { status: 'allowed', window: null, resetsAt: null,
      fiveHour: { used: 0.42, resetsAt: new Date(1_800_000_000_000).toISOString() },
      week: { used: 0.07, resetsAt: new Date(1_800_500_000_000).toISOString() } } });
  });

  it('ignores unknown notifications', () => {
    const tr = new CodexTranslator('s1');
    expect(tr.translate({ method: 'hook/started', params: {} })).toEqual([]);
    expect(tr.translate({ method: 'turn/started', params: { turn: { id: 't' } } })).toEqual([]);
  });
});
