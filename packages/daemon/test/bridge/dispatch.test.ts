import { describe, it, expect, vi } from 'vitest';
import { makeDispatcher } from '../../src/bridge/dispatch.ts';

const at = '2026-10-03T00:00:00.000Z';

function deps(overrides: any = {}) {
  return {
    sessions: { send: vi.fn().mockResolvedValue({}), interrupt: vi.fn().mockResolvedValue(undefined) },
    broker: { answer: vi.fn().mockReturnValue({}) },
    repo: {
      eventsForSession: vi.fn().mockReturnValue([
        { t: 'message.user', sessionId: 's1', text: 'hi', seq: 1, at },
        { t: 'tool.called', sessionId: 's1', agentRef: 'main', toolUseId: 't', name: 'Bash', input: { command: 'rm -rf /' }, seq: 2, at },
      ]),
    },
    reply: vi.fn(),
    ...overrides,
  };
}

describe('bridge dispatcher', () => {
  it('sendMessage forwards text to sessions.send', async () => {
    const d = deps(); await makeDispatcher(d)({ t: 'sendMessage', sessionId: 's1', text: 'go' });
    expect(d.sessions.send).toHaveBeenCalledWith('s1', { text: 'go' });
  });
  it('rejects empty prompts without calling sessions.send', async () => {
    const d = deps(); await makeDispatcher(d)({ t: 'sendMessage', sessionId: 's1', text: '  ' });
    expect(d.sessions.send).not.toHaveBeenCalled();
    expect(d.reply).toHaveBeenCalledWith({ t: 'error', message: expect.stringMatching(/empty/i) });
  });
  it('answer forwards to broker.answer', async () => {
    const d = deps(); const answer = { kind: 'permission', decision: 'deny' } as any;
    await makeDispatcher(d)({ t: 'answer', interactionId: 'i1', answer });
    expect(d.broker.answer).toHaveBeenCalledWith('i1', answer);
  });
  it('getHistory returns redacted events (no tool.called)', async () => {
    const d = deps(); await makeDispatcher(d)({ t: 'getHistory', reqId: 'r1', sessionId: 's1' });
    const call = d.reply.mock.calls[0][0];
    expect(call.t).toBe('history'); expect(call.reqId).toBe('r1');
    expect(call.events.map((e: any) => e.t)).toEqual(['message.user']);
  });
  it('getHistory with limit pages and echoes beforeSeq/hasMore', async () => {
    const page = [{ t: 'message.user', sessionId: 's1', text: 'p', seq: 5, at }];
    const d = deps(); d.repo.messagesForSession = vi.fn().mockReturnValue({ events: page, hasMore: true });
    await makeDispatcher(d)({ t: 'getHistory', reqId: 'r', sessionId: 's1', beforeSeq: 9, limit: 10 });
    expect(d.repo.messagesForSession).toHaveBeenCalledWith('s1', { beforeSeq: 9, limit: 10 });
    expect(d.reply).toHaveBeenCalledWith({ t: 'history', reqId: 'r', sessionId: 's1', events: page, beforeSeq: 9, hasMore: true });
  });
  it('getHistory caps limit at 50', async () => {
    const d = deps(); d.repo.messagesForSession = vi.fn().mockReturnValue({ events: [], hasMore: false });
    await makeDispatcher(d)({ t: 'getHistory', reqId: 'r', sessionId: 's1', limit: 500 });
    expect(d.repo.messagesForSession).toHaveBeenCalledWith('s1', { beforeSeq: undefined, limit: 50 });
  });
  it('interrupt forwards to sessions.interrupt', async () => {
    const d = deps(); await makeDispatcher(d)({ t: 'interrupt', sessionId: 's1' });
    expect(d.sessions.interrupt).toHaveBeenCalledWith('s1');
  });
});
