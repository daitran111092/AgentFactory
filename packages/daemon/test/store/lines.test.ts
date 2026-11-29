import { describe, it, expect } from 'vitest';
import type { SessionDTO, SessionLineDTO } from '@af/shared';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';

const line = (sessionId: string, mode: SessionLineDTO['mode'] = 'chat'): SessionLineDTO =>
  ({ sessionId, mode, units: [], workers: [], asks: [], recent: [], warning: null, updatedAt: '2026-09-30T10:00:00Z' });

describe('Repo.pruneLineEvents', () => {
  it('deletes only older line.updated rows of that session', () => {
    const repo = new Repo(openDb(':memory:'));
    const at = '2026-09-30T09:00:00Z';
    repo.insertEvent({ t: 'line.updated', line: line('s1') }, at);
    repo.insertEvent({ t: 'message.user', sessionId: 's1', text: 'hi', imageCount: 0 }, at);
    repo.insertEvent({ t: 'line.updated', line: line('s2') }, at);
    const keep = repo.insertEvent({ t: 'line.updated', line: line('s1') }, at);
    repo.pruneLineEvents('s1', keep);
    expect(repo.eventsForSession('s1').map((e) => e.t)).toEqual(['message.user', 'line.updated']);
    expect(repo.eventsForSession('s2').map((e) => e.t)).toEqual(['line.updated']);
  });
});

describe('Repo lines', () => {
  it('upsert/list/delete; deleteSession removes it; eventsForSession can exclude types', () => {
    const repo = new Repo(openDb(':memory:'));
    const p = repo.upsertProject('/r');
    const s: SessionDTO = { id: 's1', projectId: p.id, sliceId: null, cwd: '/r', claudeSessionId: null, runner: 'cli', state: 'idle', title: 't',
      tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false,
      createdAt: '2026-09-30T09:00:00Z', updatedAt: '2026-09-30T09:00:00Z' };
    repo.insertSession(s);
    repo.upsertLine(line('s1'));
    repo.upsertLine(line('s1', 'superpowers'));
    repo.upsertLine(line('s2'));
    expect(repo.listLines().map((l) => `${l.sessionId}:${l.mode}`).sort()).toEqual(['s1:superpowers', 's2:chat']);
    repo.deleteLine('s2');
    repo.insertEvent({ t: 'message.user', sessionId: 's1', text: 'hi', imageCount: 0 }, s.createdAt);
    repo.insertEvent({ t: 'line.updated', line: line('s1') }, s.createdAt);
    expect(repo.eventsForSession('s1').map((e) => e.t)).toEqual(['message.user', 'line.updated']);
    expect(repo.eventsForSession('s1', { excludeTypes: ['line.updated', 'line.removed'] }).map((e) => e.t)).toEqual(['message.user']);
    repo.deleteSession('s1');
    expect(repo.listLines()).toEqual([]);
  });
});
