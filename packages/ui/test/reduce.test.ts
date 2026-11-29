import { describe, it, expect } from 'vitest';
import type { AppEvent, SessionDTO, Interaction } from '@af/shared';
import { initialState, applySnapshot, reduce, withItems, groupItems, itemsFromBodies } from '../src/state/reduce.ts';

const session = (over: Partial<SessionDTO> = {}): SessionDTO => ({ id: 's', projectId: 'p', sliceId: null, cwd: '/p', claudeSessionId: null, runner: 'cli',
  state: 'running', title: 't', tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false, createdAt: 'x', updatedAt: 'x', ...over });
let seq = 0;
const ev = (body: any): AppEvent => ({ ...body, seq: ++seq, at: 'now' });
const interaction: Interaction = { id: 'i', projectId: 'p', sessionId: 's', sliceId: null, agentRef: 'main', kind: 'permission',
  payload: { kind: 'permission', toolName: 'Bash', input: {}, toolUseId: null }, status: 'pending', answer: null, createdAt: 'x', answeredAt: null };

describe('reduce', () => {
  it('applies a snapshot and session/interaction events', () => {
    let s = applySnapshot(initialState, { projects: [], sessions: [session()], interactions: [interaction], lastSeq: 5 });
    expect(s.lastSeq).toBe(5);
    s = reduce(s, { ...ev({ t: 'session.updated', session: session({ state: 'idle' }) }), seq: 6 });
    expect(s.sessions.s.state).toBe('idle');
    s = reduce(s, { ...ev({ t: 'interaction.resolved', interaction: { ...interaction, status: 'answered' } }), seq: 7 });
    expect(s.interactions).toEqual({});
    const same = reduce(s, { ...ev({ t: 'session.updated', session: session({ state: 'error' }) }), seq: 7 });
    expect(same).toBe(s); // duplicate seq ignored
  });

  it('builds chat items only for loaded sessions and pairs tool results', () => {
    seq = 0;
    let s = reduce(initialState, ev({ t: 'message.user', sessionId: 's', text: 'hi', imageCount: 0 }));
    expect(s.items.s).toBeUndefined();
    s = withItems(s, 's', [ev({ t: 'message.user', sessionId: 's', text: 'hi', imageCount: 1 })]);
    s = reduce(s, ev({ t: 'tool.called', sessionId: 's', agentRef: 'main', toolUseId: 't1', name: 'Bash', input: { command: 'ls' } }));
    s = reduce(s, ev({ t: 'tool.result', sessionId: 's', agentRef: 'main', toolUseId: 't1', ok: true, summary: 'a.ts' }));
    s = reduce(s, ev({ t: 'turn.finished', sessionId: 's', usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.1, durationMs: 3, isError: false }));
    expect(s.items.s.map((i) => i.kind)).toEqual(['user', 'tool', 'turn']);
    expect(s.items.s[1]).toMatchObject({ kind: 'tool', result: { ok: true, summary: 'a.ts' } });
  });

  it('withItems ignores live events already included in the fetched list', () => {
    seq = 100;
    const a = ev({ t: 'message.user', sessionId: 's', text: 'a', imageCount: 0 });
    let s = withItems(initialState, 's', [a]);
    s = reduce({ ...s, lastSeq: 0 }, a);
    expect(s.items.s).toHaveLength(1);
  });

  it('keeps live events that arrive while a session is loading', () => {
    seq = 0;
    const toolEvent = ev({ t: 'tool.called', sessionId: 's', agentRef: 'main', toolUseId: 't1', name: 'Bash', input: { command: 'ls' } });
    let s = reduce(initialState, toolEvent);
    expect(s.items.s).toBeUndefined();
    expect(s.pending.s).toHaveLength(1);
    const userEvent = { t: 'message.user' as const, sessionId: 's', text: 'hi', imageCount: 0, seq: 0, at: 'now' };
    s = withItems(s, 's', [userEvent]);
    expect(s.items.s).toHaveLength(2);
    expect(s.items.s.map((i) => i.kind)).toEqual(['user', 'tool']);
    expect(s.items.s.map((i) => i.seq)).toEqual([0, 1]);
    expect(s.pending.s).toBeUndefined();
  });

  it('does not duplicate a pending event that the fetch already contained', () => {
    seq = 0;
    const event = ev({ t: 'message.user', sessionId: 's', text: 'hi', imageCount: 0 });
    let s = reduce(initialState, event);
    expect(s.pending.s).toHaveLength(1);
    s = withItems(s, 's', [event]);
    expect(s.items.s).toHaveLength(1);
    expect(s.pending.s).toBeUndefined();
  });

  it('session.removed drops sessions/items/itemsSeq/pending/interactions for that id', () => {
    seq = 100; // above any lastSeq baked into applySnapshot below
    let s = applySnapshot(initialState, {
      projects: [], sessions: [session({ id: 's' }), session({ id: 'other' })],
      interactions: [interaction, { ...interaction, id: 'i2', sessionId: 'other' }], lastSeq: 5,
    });
    s = withItems(s, 's', [ev({ t: 'message.user', sessionId: 's', text: 'hi', imageCount: 0 })]);
    // Also stash a pending event for good measure.
    s = reduce(s, ev({ t: 'tool.called', sessionId: 's', agentRef: 'main', toolUseId: 't1', name: 'X', input: {} }));
    s = reduce(s, ev({ t: 'session.removed', sessionId: 's', projectId: 'p' }));
    expect(s.sessions.s).toBeUndefined();
    expect(s.sessions.other).toBeDefined();
    expect(s.items.s).toBeUndefined();
    expect(s.itemsSeq.s).toBeUndefined();
    expect(s.pending.s).toBeUndefined();
    expect(s.interactions.i).toBeUndefined();
    expect(s.interactions.i2).toBeDefined();
  });
});

describe('groupItems', () => {
  it('nests subagent items (including nested subagents) under their spawn', () => {
    const items = itemsFromBodies([
      { t: 'message.user', sessionId: 's', text: 'go', imageCount: 0 },
      { t: 'tool.called', sessionId: 's', agentRef: 'main', toolUseId: 'task1', name: 'Agent', input: {} },
      { t: 'agent.spawned', sessionId: 's', agentRef: 'sub:task1', parentRef: 'main', kind: 'Explore', description: 'Find' },
      { t: 'tool.called', sessionId: 's', agentRef: 'sub:task1', toolUseId: 't2', name: 'Grep', input: {} },
      { t: 'agent.spawned', sessionId: 's', agentRef: 'sub:t3', parentRef: 'sub:task1', kind: 'general', description: 'Deep' },
      { t: 'message.assistant', sessionId: 's', agentRef: 'sub:t3', text: 'deep result' },
      { t: 'agent.finished', sessionId: 's', agentRef: 'sub:task1' },
      { t: 'message.assistant', sessionId: 's', agentRef: 'main', text: 'done' },
    ]);
    const tree = groupItems(items);
    expect(tree.map((n) => n.item.kind)).toEqual(['user', 'tool', 'agent', 'assistant']);
    const agent = tree[2];
    expect(agent.item).toMatchObject({ kind: 'agent', finished: true });
    expect(agent.children.map((n) => n.item.kind)).toEqual(['tool', 'agent']);
    expect(agent.children[1].children[0].item).toMatchObject({ kind: 'assistant', text: 'deep result' });
  });

  it('a repeated agent.spawned of a known ref reuses its chat block: one head, running again', () => {
    const spawned = { t: 'agent.spawned', sessionId: 's', agentRef: 'sub:a', parentRef: 'main', kind: 'Explore', description: 'Find usages' } as const;
    const items = itemsFromBodies([spawned, { t: 'agent.finished', sessionId: 's', agentRef: 'sub:a' }, spawned]);
    expect(items.filter((i) => i.kind === 'agent')).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'agent', agentRef: 'sub:a', finished: false, seq: 1 });
    expect(itemsFromBodies([spawned, { t: 'agent.finished', sessionId: 's', agentRef: 'sub:a' }])[0]).toMatchObject({ finished: true });
  });
});
