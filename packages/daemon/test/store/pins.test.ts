import { describe, it, expect } from 'vitest';
import type { SessionDTO } from '@af/shared';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';

const AT = '2026-10-01T09:00:00Z';

function setup() {
  const repo = new Repo(openDb(':memory:'), () => AT);
  const p = repo.upsertProject('/r');
  const s: SessionDTO = { id: 's1', projectId: p.id, sliceId: null, cwd: '/r', claudeSessionId: null, runner: 'cli', state: 'idle', title: 't',
    tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false,
    createdAt: AT, updatedAt: AT };
  repo.insertSession(s);
  return repo;
}

describe('Repo pins', () => {
  it('pins a message with its text snapshot, idempotently, and lists them newest first', () => {
    const repo = setup();
    const u = repo.insertEvent({ t: 'message.user', sessionId: 's1', text: 'list the tasks', imageCount: 0 }, AT);
    const a = repo.insertEvent({ t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: '1. A\n2. B' }, AT);
    repo.pinMessage('s1', u, 'user', 'list the tasks', '2026-10-01T09:00:01Z');
    repo.pinMessage('s1', a, 'assistant', '1. A\n2. B', '2026-10-01T09:00:02Z');
    repo.pinMessage('s1', a, 'assistant', '1. A\n2. B', '2026-10-01T09:00:03Z');
    expect(repo.listPins('s1')).toEqual([
      { sessionId: 's1', seq: a, role: 'assistant', text: '1. A\n2. B', pinnedAt: '2026-10-01T09:00:02Z' },
      { sessionId: 's1', seq: u, role: 'user', text: 'list the tasks', pinnedAt: '2026-10-01T09:00:01Z' },
    ]);
    expect(repo.listAllPins().map((p) => p.seq)).toEqual([a, u]);
  });

  it('keeps the snapshot after the event is pruned; unpin and deleteSession remove pins', () => {
    const repo = setup();
    const a = repo.insertEvent({ t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'tasks' }, '2026-08-01T00:00:00Z');
    repo.pinMessage('s1', a, 'assistant', 'tasks', AT);
    repo.pruneEvents('2026-09-01T00:00:00Z');
    expect(repo.listPins('s1').map((p) => p.text)).toEqual(['tasks']);
    expect(repo.unpinMessage('s1', a)).toBe(true);
    expect(repo.unpinMessage('s1', a)).toBe(false);
    repo.pinMessage('s1', a, 'assistant', 'tasks', AT);
    repo.deleteSession('s1');
    expect(repo.listAllPins()).toEqual([]);
  });

  it('getEvent returns one event of a session or undefined', () => {
    const repo = setup();
    const u = repo.insertEvent({ t: 'message.user', sessionId: 's1', text: 'hi', imageCount: 0 }, AT);
    expect(repo.getEvent('s1', u)?.t).toBe('message.user');
    expect(repo.getEvent('s2', u)).toBeUndefined();
    expect(repo.getEvent('s1', 999)).toBeUndefined();
  });
});
