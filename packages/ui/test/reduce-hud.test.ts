import { describe, it, expect } from 'vitest';
import type { AppEvent } from '@af/shared';
import { initialState, withItems, reduce } from '../src/state/reduce.ts';

const ev = (seq: number, at: string, body: Record<string, unknown>) => ({ seq, at, ...body }) as unknown as AppEvent;

describe('HUD data in the reducer', () => {
  it('turn and agent items keep their event time; turn keeps apiDurationMs', () => {
    const s = withItems(initialState, 's1', [
      ev(1, '2026-11-30T10:00:00Z', { t: 'agent.spawned', sessionId: 's1', agentRef: 'sub:t1', parentRef: 'main', kind: 'Explore', description: 'look' }),
      ev(2, '2026-11-30T10:01:00Z', { t: 'turn.finished', sessionId: 's1', usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, costUsd: null, durationMs: 9, isError: false, apiDurationMs: 5 }),
    ]);
    expect(s.items.s1).toEqual([
      expect.objectContaining({ kind: 'agent', at: '2026-11-30T10:00:00Z' }),
      expect.objectContaining({ kind: 'turn', at: '2026-11-30T10:01:00Z', apiDurationMs: 5 }),
    ]);
  });

  it('session.env stores the env per session', () => {
    const env = { git: { branch: 'main', dirty: true, ahead: 1, behind: 0 }, config: { claudeMd: 2, rules: 0, mcps: 3, hooks: 1 } };
    const s = reduce(initialState, ev(1, 'x', { t: 'session.env', sessionId: 's1', env }));
    expect(s.env.s1).toEqual(env);
  });
});
