import { describe, it, expect, beforeEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import type { SessionDTO, Interaction } from '@af/shared';
import { tmpDir } from './helpers.ts';

let repo: Repo;
beforeEach(() => { repo = new Repo(openDb(':memory:')); });

const session = (projectId: string, over: Partial<SessionDTO> = {}): SessionDTO => ({
  id: 's1', projectId, cwd: '/p', claudeSessionId: null, runner: 'cli', state: 'new', title: 'T',
  tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...over,
});

describe('Repo', () => {
  it('upserts projects by root and names them after the folder', () => {
    const a = repo.upsertProject('/Users/x/Projects/my-project');
    const b = repo.upsertProject('/Users/x/Projects/my-project');
    expect(a.id).toBe(b.id);
    expect(a.name).toBe('my-project');
    expect(repo.listProjects()).toHaveLength(1);
  });

  it('stores and patches sessions', () => {
    const p = repo.upsertProject('/p');
    repo.insertSession(session(p.id));
    const s = repo.updateSession('s1', { state: 'running', claudeSessionId: 'c-1', costUsd: 0.5 });
    expect(s.state).toBe('running');
    expect(s.claudeSessionId).toBe('c-1');
    expect(s.costUsd).toBe(0.5);
    expect(s.updatedAt).not.toBe('2026-01-01T00:00:00Z');
    expect(() => repo.updateSession('missing', { state: 'idle' })).toThrow(/not found/i);
  });

  it('appends events with increasing seq and reads them back by session', () => {
    const s1 = repo.insertEvent({ t: 'message.user', sessionId: 'a', text: 'hi', imageCount: 0 }, '2026-01-01T00:00:00Z');
    const s2 = repo.insertEvent({ t: 'message.user', sessionId: 'b', text: 'yo', imageCount: 0 }, '2026-01-02T00:00:00Z');
    expect(s2).toBeGreaterThan(s1);
    expect(repo.eventsSince(s1).map((e) => e.seq)).toEqual([s2]);
    expect(repo.eventsForSession('a')).toHaveLength(1);
    expect(repo.lastSeq()).toBe(s2);
    expect(repo.pruneEvents('2026-01-01T12:00:00Z')).toBe(1);
    expect(repo.eventsSince(0)).toHaveLength(1);
  });

  it('eventsOfTypes returns only the given types of one session, in order', () => {
    repo.insertEvent({ t: 'tool.called', sessionId: 'a', agentRef: 'main', toolUseId: 'u1', name: 'Write', input: {} }, '2026-01-01T00:00:00Z');
    repo.insertEvent({ t: 'message.user', sessionId: 'a', text: 'hi', imageCount: 0 }, '2026-01-01T00:00:00Z');
    repo.insertEvent({ t: 'files.touched', sessionId: 'a', agentRef: 'main', paths: ['x'] }, '2026-01-01T00:00:00Z');
    repo.insertEvent({ t: 'tool.called', sessionId: 'b', agentRef: 'main', toolUseId: 'u2', name: 'Write', input: {} }, '2026-01-01T00:00:00Z');
    expect(repo.eventsOfTypes('a', ['tool.called', 'files.touched']).map((e) => e.t)).toEqual(['tool.called', 'files.touched']);
    expect(repo.eventsOfTypes('a', [])).toEqual([]);
  });

  it('round-trips interactions', () => {
    const i: Interaction = { id: 'i1', projectId: 'p', sessionId: 's', agentRef: 'main', kind: 'permission',
      payload: { kind: 'permission', toolName: 'Bash', input: { command: 'ls' }, toolUseId: 't1' },
      status: 'pending', answer: null, createdAt: 'x', answeredAt: null };
    repo.insertInteraction(i);
    repo.updateInteraction({ ...i, status: 'answered', answer: { kind: 'permission', decision: 'allow' }, answeredAt: 'y' });
    expect(repo.getInteraction('i1')?.answer).toEqual({ kind: 'permission', decision: 'allow' });
    expect(repo.listInteractions('pending')).toHaveLength(0);
    expect(repo.listInteractions('answered')).toHaveLength(1);
  });

  it('indexes history entries by file', () => {
    repo.upsertHistory({ claudeSessionId: 'c1', projectRoot: '/p', title: 'Hello', lastAt: '2026-02-01T00:00:00Z', turns: 3, file: '/h/c1.jsonl' }, 111);
    repo.upsertHistory({ claudeSessionId: 'c1', projectRoot: '/p', title: 'Hello 2', lastAt: '2026-02-02T00:00:00Z', turns: 4, file: '/h/c1.jsonl' }, 222);
    expect(repo.getHistoryByFile('/h/c1.jsonl')?.fileMtime).toBe(222);
    expect(repo.getHistory('c1')?.title).toBe('Hello 2');
    expect(repo.listHistory('/p')).toHaveLength(1);
    expect(repo.listHistory('/other')).toHaveLength(0);
  });

  it('round-trips permissionMode and effort, defaulting to default / null', () => {
    const p = repo.upsertProject('/p');
    repo.insertSession(session(p.id));
    expect(repo.getSession('s1')).toMatchObject({ permissionMode: 'default', effort: null });
    expect(repo.updateSession('s1', { permissionMode: 'plan', effort: 'high' })).toMatchObject({ permissionMode: 'plan', effort: 'high' });
    expect(repo.updateSession('s1', { permissionMode: 'bypassPermissions', effort: null })).toMatchObject({ permissionMode: 'bypassPermissions', effort: null });
  });

  it('defaults favorite to false and round-trips patching favorite', () => {
    const p = repo.upsertProject('/p');
    repo.insertSession(session(p.id));
    expect(repo.getSession('s1')?.favorite).toBe(false);
    expect(repo.updateSession('s1', { favorite: true }).favorite).toBe(true);
    expect(repo.getSession('s1')?.favorite).toBe(true);
    expect(repo.updateSession('s1', { favorite: false }).favorite).toBe(false);
  });

  it('deleteSession removes the row and its events; returns false if unknown', () => {
    const p = repo.upsertProject('/p');
    repo.insertSession(session(p.id, { id: 'sX' }));
    repo.insertEvent({ t: 'message.user', sessionId: 'sX', text: 'hi', imageCount: 0 }, '2026-01-01T00:00:00Z');
    repo.insertEvent({ t: 'message.user', sessionId: 'other', text: 'z', imageCount: 0 }, '2026-01-01T00:00:00Z');
    expect(repo.deleteSession('sX')).toBe(true);
    expect(repo.getSession('sX')).toBeUndefined();
    expect(repo.eventsForSession('sX')).toEqual([]);
    expect(repo.eventsForSession('other')).toHaveLength(1);
    expect(repo.deleteSession('missing')).toBe(false);
  });

  it('persists and patches a session accountId', () => {
    const p = repo.upsertProject('/w/acc');
    const now = new Date().toISOString();
    repo.insertSession({ id: 'sa', projectId: p.id, cwd: '/w/acc', claudeSessionId: null, runner: 'cli', state: 'new',
      title: 't', tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false,
      accountId: 'default', createdAt: now, updatedAt: now });
    expect(repo.getSession('sa')!.accountId).toBe('default');
    expect(repo.updateSession('sa', { accountId: 'a2' }).accountId).toBe('a2');
  });
});
