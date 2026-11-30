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
  id: 's1', projectId, sliceId: null, cwd: '/p', claudeSessionId: null, runner: 'cli', state: 'new', title: 'T',
  tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...over,
});

describe('Repo', () => {
  it('upserts projects by root and names them after the folder', () => {
    const a = repo.upsertProject('/Users/x/Projects/web-portal');
    const b = repo.upsertProject('/Users/x/Projects/web-portal');
    expect(a.id).toBe(b.id);
    expect(a.name).toBe('web-portal');
    expect(a.aidlc).toBe('none');
    expect(repo.listProjects()).toHaveLength(1);
  });

  it('round-trips inReview (default false)', () => {
    const p = repo.upsertProject('/tmp/ir');
    repo.insertSession(session(p.id, { id: 'r1' }));
    expect(repo.getSession('r1')!.inReview).toBe(false);
    expect(repo.updateSession('r1', { inReview: true }).inReview).toBe(true);
    repo.insertSession(session(p.id, { id: 'r2', inReview: true }));
    expect(repo.getSession('r2')!.inReview).toBe(true);
  });

  it('round-trips parentId / following / familyColor (defaults null/false/null)', () => {
    const p = repo.upsertProject('/p');
    repo.insertSession(session(p.id));
    expect(repo.getSession('s1')).toMatchObject({ parentId: null, following: false, familyColor: null });
    repo.insertSession(session(p.id, { id: 's2', parentId: 's1', following: true, familyColor: '#ff0000' }));
    expect(repo.getSession('s2')).toMatchObject({ parentId: 's1', following: true, familyColor: '#ff0000' });
    const u = repo.updateSession('s1', { following: true, familyColor: '#00ff00', parentId: 's2' });
    expect(u).toMatchObject({ parentId: 's2', following: true, familyColor: '#00ff00' });
    expect(repo.updateSession('s1', { following: false, parentId: null }).following).toBe(false);
  });

  it('round-trips vendor; a row without a vendor value reads claude', () => {
    const db = openDb(':memory:'); const r = new Repo(db);
    const p = r.upsertProject('/p');
    r.insertSession(session(p.id, { vendor: 'codex' }));
    expect(r.getSession('s1')!.vendor).toBe('codex');
    db.prepare("INSERT INTO sessions (id, project_id, cwd, runner, state, title, created_at, updated_at) VALUES ('old', ?, '/p', 'cli', 'new', 'T', 'a', 'a')").run(p.id);
    expect(r.getSession('old')!.vendor).toBe('claude');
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

  it('session round-trips accountPinned, ctxUsed, ctxWindow', () => {
    const p = repo.upsertProject('/p');
    repo.insertSession(session(p.id));
    expect(repo.getSession('s1')).toMatchObject({ vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null });
    const s = repo.updateSession('s1', { accountPinned: true, ctxUsed: 29990, ctxWindow: 1000000 });
    expect(s).toMatchObject({ accountPinned: true, ctxUsed: 29990, ctxWindow: 1000000 });
    expect(repo.updateSession('s1', { ctxUsed: null })).toMatchObject({ ctxUsed: null });
  });

  it('updateSession with touch: false keeps updated_at (housekeeping must not reorder the sidebar)', () => {
    const p = repo.upsertProject('/p');
    repo.insertSession(session(p.id));
    expect(repo.updateSession('s1', { state: 'suspended' }, { touch: false })).toMatchObject({ state: 'suspended', updatedAt: '2026-01-01T00:00:00Z' });
  });

  it('messagesForSession pages newest first, oldest→newest inside a page', () => {
    const seqs: number[] = [];
    for (let i = 1; i <= 12; i++) seqs.push(repo.insertEvent({ t: 'message.user', sessionId: 'a', text: `m${i}`, imageCount: 0 }, '2026-01-01T00:00:00Z'));
    repo.insertEvent({ t: 'tool.called', sessionId: 'a', agentRef: 'main', toolUseId: 't', name: 'Bash', input: {} } as any, '2026-01-01T00:00:00Z');
    repo.insertEvent({ t: 'message.user', sessionId: 'b', text: 'other', imageCount: 0 }, '2026-01-01T00:00:00Z');
    const p1 = repo.messagesForSession('a', { limit: 10 });
    expect(p1.events.map((e: any) => e.text)).toEqual(['m3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10', 'm11', 'm12']);
    expect(p1.hasMore).toBe(true);
    const p2 = repo.messagesForSession('a', { beforeSeq: seqs[2], limit: 10 });
    expect(p2.events.map((e: any) => e.text)).toEqual(['m1', 'm2']);
    expect(p2.hasMore).toBe(false);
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

  it('age pruning keeps line.reported rows (works must not renumber)', () => {
    repo.insertEvent({ t: 'line.reported', sessionId: 'a', tool: 'step', input: { step: 'brainstorm', title: 'A', new: true } }, '2026-01-01T00:00:00Z');
    repo.insertEvent({ t: 'tool.called', sessionId: 'a', agentRef: 'main', toolUseId: 'u1', name: 'Bash', input: {} }, '2026-01-01T00:00:00Z');
    expect(repo.pruneEvents('2026-01-01T12:00:00Z')).toBe(1);
    expect(repo.eventsSince(0).map((e) => e.t)).toEqual(['line.reported']);
  });

  it('round-trips interactions', () => {
    const i: Interaction = { id: 'i1', projectId: 'p', sessionId: 's', sliceId: null, agentRef: 'main', kind: 'permission',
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

  it('confirmUnit / listConfirmed per session; idempotent; deleteSession removes them', () => {
    const p = repo.upsertProject('/p');
    repo.insertSession(session(p.id, { id: 'sX' }));
    repo.confirmUnit('sX', 'rocket:idea:1');
    repo.confirmUnit('sX', 'rocket:idea:1');
    repo.confirmUnit('sX', 'rocket:/r/p.md');
    repo.confirmUnit('other', 'rocket:idea:1');
    expect(repo.listConfirmed('sX').sort()).toEqual(['rocket:/r/p.md', 'rocket:idea:1']);
    repo.deleteSession('sX');
    expect(repo.listConfirmed('sX')).toEqual([]);
    expect(repo.listConfirmed('other')).toEqual(['rocket:idea:1']);
  });

  it('upsertWorkUnits / listWorkUnits per backlog path; upsert refreshes text and section; hasWorkUnit', () => {
    repo.upsertWorkUnits('/p', [{ id: 'aaaaaa', path: '/p/.backlogs/a.md', text: 'One', section: 'inbox' },
      { id: 'bbbbbb', path: '/p/.backlogs/b.md', text: 'Two', section: 'now' }]);
    repo.upsertWorkUnits('/p', [{ id: 'aaaaaa', path: '/p/.backlogs/a.md', text: 'One, done', section: 'done' }]);
    expect(repo.listWorkUnits('/p/.backlogs/a.md')).toMatchObject([{ id: 'aaaaaa', text: 'One, done', section: 'done' }]);
    expect(repo.listWorkUnits('/p/.backlogs/b.md')).toMatchObject([{ id: 'bbbbbb', text: 'Two', section: 'now' }]);
    expect(repo.hasWorkUnit('bbbbbb')).toBe(true);
    expect(repo.hasWorkUnit('cccccc')).toBe(false);
  });

  it('work unit times: first_seen stays, an upsert or touchWorkUnits moves last_seen only', () => {
    let at = '2026-10-01T10:00:00.000Z';
    const r = new Repo(openDb(':memory:'), () => at);
    const P = '/p/.backlogs/a.md';
    r.upsertWorkUnits('/p', [{ id: 'aaaaaa', path: P, text: 'One', section: 'inbox' }, { id: 'bbbbbb', path: P, text: 'Two', section: 'now' }]);
    at = '2026-10-01T11:00:00.000Z';
    r.upsertWorkUnits('/p', [{ id: 'aaaaaa', path: P, text: 'One', section: 'inbox' }]);
    at = '2026-10-01T12:00:00.000Z';
    r.touchWorkUnits(['bbbbbb', 'zzzzzz']);
    expect(r.listWorkUnits(P)).toEqual([
      { id: 'aaaaaa', text: 'One', section: 'inbox', firstSeen: '2026-10-01T10:00:00.000Z', lastSeen: '2026-10-01T11:00:00.000Z' },
      { id: 'bbbbbb', text: 'Two', section: 'now', firstSeen: '2026-10-01T10:00:00.000Z', lastSeen: '2026-10-01T12:00:00.000Z' }]);
    expect(r.hasWorkUnit('zzzzzz')).toBe(false);
  });

  it('migrates an old sessions table: adds permission_mode (default) and effort (null)', () => {
    const file = join(tmpDir('af-db-'), 'old.db');
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, root TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        aidlc TEXT NOT NULL DEFAULT 'none', visible INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
      CREATE TABLE sessions (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), slice_id TEXT, cwd TEXT NOT NULL,
        claude_session_id TEXT, runner TEXT NOT NULL, state TEXT NOT NULL, title TEXT NOT NULL, role TEXT, work_item_id TEXT,
        tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0,
        last_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO projects VALUES ('p1', '/old', 'old', 'none', 1, 'x');
      INSERT INTO sessions (id, project_id, cwd, runner, state, title, created_at, updated_at)
        VALUES ('s-old', 'p1', '/old', 'cli', 'suspended', 'Old', 'x', 'x');`);
    old.close();
    const migrated = new Repo(openDb(file));
    expect(migrated.getSession('s-old')).toMatchObject({ permissionMode: 'default', effort: null, title: 'Old' });
    expect(migrated.updateSession('s-old', { permissionMode: 'auto', effort: 'max' })).toMatchObject({ permissionMode: 'auto', effort: 'max' });
    expect(new Repo(openDb(file)).getSession('s-old')).toMatchObject({ permissionMode: 'auto', effort: 'max' }); // reopening is idempotent
  });

  it('persists and patches a session accountId', () => {
    const p = repo.upsertProject('/w/acc');
    const now = new Date().toISOString();
    repo.insertSession({ id: 'sa', projectId: p.id, sliceId: null, cwd: '/w/acc', claudeSessionId: null, runner: 'cli', state: 'new',
      title: 't', tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false,
      accountId: 'default', vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false, createdAt: now, updatedAt: now });
    expect(repo.getSession('sa')!.accountId).toBe('default');
    expect(repo.updateSession('sa', { accountId: 'a2' }).accountId).toBe('a2');
  });
});

describe('pruneEnvEvents', () => {
  it('keeps only the latest session.env row of that session', () => {
    const env = (b: string) => ({ git: { branch: b, dirty: false, ahead: 0, behind: 0 }, config: { claudeMd: 0, rules: 0, mcps: 0, hooks: 0 } });
    repo.insertEvent({ t: 'session.env', sessionId: 's1', env: env('a') }, 'x');
    repo.insertEvent({ t: 'session.env', sessionId: 's2', env: env('a') }, 'x');
    const keep = repo.insertEvent({ t: 'session.env', sessionId: 's1', env: env('b') }, 'x');
    repo.pruneEnvEvents('s1', keep);
    const left = repo.eventsSince(0).filter((e) => e.t === 'session.env').map((e) => [e.sessionId, (e as { env: { git: { branch: string } } }).env.git.branch]);
    expect(left).toEqual([['s2', 'a'], ['s1', 'b']]);
  });
});
