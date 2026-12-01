import { describe, it, expect } from 'vitest';
import type { AppEvent } from '@af/shared';
import { applySnapshot, initialState, reduce } from '../src/state/reduce.ts';

const at = '2026-12-01T10:00:00Z';
const review = [{ name: 'review', description: 'Review a PR', builtin: true }];

describe('slash commands in the UI store', () => {
  it('snapshot, session.commands update/clear, session.removed — never queued as a chat item', () => {
    let s = applySnapshot(initialState, { projects: [], sessions: [], interactions: [], commands: { s1: review }, lastSeq: 1 });
    expect(s.commands).toEqual({ s1: review });
    s = reduce(s, { t: 'session.commands', sessionId: 's2', commands: [{ name: 'skill', description: 'x', argumentHint: '[a]' }], seq: 2, at } as AppEvent);
    expect(Object.keys(s.commands).sort()).toEqual(['s1', 's2']);
    s = reduce(s, { t: 'session.commands', sessionId: 's2', commands: [], seq: 3, at } as AppEvent);
    expect(s.commands).toEqual({ s1: review });
    s = reduce(s, { t: 'session.removed', sessionId: 's1', projectId: 'p', seq: 4, at } as AppEvent);
    expect(s.commands).toEqual({});
    expect(s.pending).toEqual({});
  });

  it('a snapshot without commands resets them', () => {
    const s = applySnapshot({ ...initialState, commands: { s1: review } }, { projects: [], sessions: [], interactions: [], lastSeq: 1 });
    expect(s.commands).toEqual({});
  });
});
