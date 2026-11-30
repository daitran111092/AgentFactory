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

describe('Repo closed tasks', () => {
  it('closes ids idempotently, lists them in close order, reopens and lists all as DTOs', () => {
    const repo = setup();
    repo.closeTasks('s1', ['task:W1:T1', 'task:W1:T2']);
    repo.closeTasks('s1', ['task:W1:T1']);
    expect(repo.listClosedTasks('s1')).toEqual(['task:W1:T1', 'task:W1:T2']);
    expect(repo.listAllClosedTasks()).toEqual([
      { sessionId: 's1', unitId: 'task:W1:T1', closedAt: AT },
      { sessionId: 's1', unitId: 'task:W1:T2', closedAt: AT },
    ]);
    expect(repo.reopenTask('s1', 'task:W1:T1')).toBe(true);
    expect(repo.reopenTask('s1', 'task:W1:nope')).toBe(false);
    expect(repo.listClosedTasks('s1')).toEqual(['task:W1:T2']);
  });

  it('deleteSession removes its closed tasks', () => {
    const repo = setup();
    repo.closeTasks('s1', ['task:W1:T1']);
    repo.deleteSession('s1');
    expect(repo.listClosedTasks('s1')).toEqual([]);
    expect(repo.listAllClosedTasks()).toEqual([]);
  });
});
