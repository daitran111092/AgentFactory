import { describe, it, expect } from 'vitest';
import type { AppEventBody, RunnerEvent } from '@af/shared';
import { OpencodeTranslator, usageOf } from '../src/runner/opencodeTranslate.ts';

const bodies = (evs: RunnerEvent[]) => evs.flatMap((e) => (e.kind === 'event' ? [e.body] : [])) as AppEventBody[];

describe('OpencodeTranslator', () => {
  it('buffers assistant chunks into one message and flushes before a tool call', () => {
    const tr = new OpencodeTranslator('s1');
    expect(bodies(tr.translate({ sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'Hel' } }))).toEqual([]);
    expect(bodies(tr.translate({ sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'lo' } }))).toEqual([]);
    const out = bodies(tr.translate({ sessionUpdate: 'tool_call', toolCallId: 't1', name: 'shell', kind: 'execute', rawInput: { command: 'ls' } }));
    expect(out).toContainEqual({ t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'Hello' });
    expect(out.some((b) => b.t === 'tool.called')).toBe(false); // waits for the richer update
    const upd = bodies(tr.translate({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'in_progress', rawInput: { command: 'ls' } }));
    expect(upd).toEqual([{ t: 'tool.called', sessionId: 's1', agentRef: 'main', toolUseId: 't1', name: 'shell', input: { command: 'ls' } }]);
  });

  it('tool completion carries ok/summary, and edit paths become files.touched', () => {
    const tr = new OpencodeTranslator('s1');
    tr.translate({ sessionUpdate: 'tool_call', toolCallId: 't1', name: 'edit', kind: 'edit', rawInput: { filePath: '/w/a.ts' } });
    const done = bodies(tr.translate({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'patched' } }], rawOutput: { metadata: { exit: 0 } } }));
    expect(done).toEqual(expect.arrayContaining([
      { t: 'tool.called', sessionId: 's1', agentRef: 'main', toolUseId: 't1', name: 'edit', input: { filePath: '/w/a.ts' } },
      { t: 'files.touched', sessionId: 's1', agentRef: 'main', paths: ['/w/a.ts'] },
      { t: 'tool.result', sessionId: 's1', agentRef: 'main', toolUseId: 't1', ok: true, summary: 'patched' },
    ]));
    expect(tr.flush()).toEqual([]);
  });

  it('a failed tool (non-zero exit) is not ok', () => {
    const tr = new OpencodeTranslator('s1');
    tr.translate({ sessionUpdate: 'tool_call', toolCallId: 't1', name: 'shell', kind: 'execute', rawInput: { command: 'false' } });
    const done = bodies(tr.translate({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: { metadata: { exit: 1 } } }));
    expect(done).toContainEqual({ t: 'tool.result', sessionId: 's1', agentRef: 'main', toolUseId: 't1', ok: false, summary: '' });
  });

  it('usage_update feeds context and cost; finishTurn emits the per-turn delta', () => {
    const tr = new OpencodeTranslator('s1');
    expect(bodies(tr.translate({ sessionUpdate: 'usage_update', used: 50, size: 200, cost: { amount: 0.25, currency: 'USD' } })))
      .toEqual([{ t: 'session.context', sessionId: 's1', used: 50, window: 200 }]);
    const first = bodies(tr.finishTurn({ usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 0 }, durationMs: 7, isError: false, costUsd: null }));
    expect(first).toContainEqual(expect.objectContaining({ t: 'turn.finished', costUsd: 0.25, durationMs: 7 }));
    tr.translate({ sessionUpdate: 'usage_update', used: 60, size: 200, cost: { amount: 0.4, currency: 'USD' } });
    const second = bodies(tr.finishTurn({ usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, durationMs: 1, isError: false, costUsd: null }));
    expect(second).toContainEqual(expect.objectContaining({ t: 'turn.finished', costUsd: expect.closeTo(0.15, 5) }));
  });

  it('usageOf maps prompt result tokens', () => {
    expect(usageOf({ usage: { inputTokens: 4, outputTokens: 5, cachedReadTokens: 6 } })).toEqual({ input: 4, output: 5, cacheRead: 6, cacheWrite: 0 });
  });
});
