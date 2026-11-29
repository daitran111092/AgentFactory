import { describe, it, expect, beforeEach } from 'vitest';
import { agentKey, type AppEventBody, type SessionDTO } from '@af/shared';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';
import { EventBus } from '../../src/events/bus.ts';
import { AgentTracker } from '../../src/agents/tracker.ts';

const NOW = Date.parse('2026-09-28T12:00:00Z');
let repo: Repo, bus: EventBus, projectId: string;

const session = (id: string, over: Partial<SessionDTO> = {}): SessionDTO => ({
  id, projectId, sliceId: null, cwd: '/p', claudeSessionId: null, runner: 'cli', state: 'suspended', title: `title ${id}`,
  tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false, createdAt: '2026-09-28T11:00:00Z', updatedAt: '2026-09-28T11:00:00Z', ...over,
});
const store = (s: SessionDTO, bodies: AppEventBody[]) => {
  repo.insertSession(s);
  repo.insertEvent({ t: 'session.created', session: { ...s, state: 'running' } }, s.createdAt);
  for (const b of bodies) repo.insertEvent(b, s.createdAt);
};
const spawn = (sessionId: string): AppEventBody => ({ t: 'agent.spawned', sessionId, agentRef: 'sub:t1', parentRef: 'main', kind: 'Explore', description: 'Find usages' });

beforeEach(() => {
  repo = new Repo(openDb(':memory:'));
  bus = new EventBus(repo);
  projectId = repo.upsertProject('/p').id;
});

describe('AgentTracker', () => {
  it('rebuilds recent sessions from their events; DB state wins for main', () => {
    store(session('s1'), [spawn('s1'), { t: 'files.touched', sessionId: 's1', agentRef: 'sub:t1', paths: ['/p/a.ts'] }]);
    const t = new AgentTracker({ repo, bus, now: () => NOW });
    t.start();
    const byKey = Object.fromEntries(t.list().map((a) => [agentKey(a.sessionId, a.ref), a]));
    expect(byKey[agentKey('s1', 'main')]).toMatchObject({ status: 'idle', description: 'title s1' });
    // the session is suspended in the DB, so a subagent left "running" in the log is finished
    expect(byKey[agentKey('s1', 'sub:t1')]).toMatchObject({ status: 'finished', files: ['/p/a.ts'] });
  });

  it('sessions older than 7 days only get a main agent from the SessionDTO', () => {
    const old = '2026-09-20T11:00:00Z';
    store(session('old', { createdAt: old, updatedAt: old, state: 'error' }), [spawn('old')]);
    const t = new AgentTracker({ repo, bus, now: () => NOW });
    t.start();
    expect(t.list().map((a) => a.ref)).toEqual(['main']);
    expect(t.list()[0]).toMatchObject({ sessionId: 'old', status: 'error' });
  });

  it('follows live bus events after start, and stops following after stop()', () => {
    const t = new AgentTracker({ repo, bus, now: () => NOW });
    t.start();
    repo.insertSession(session('s2', { state: 'running' }));
    bus.publish({ t: 'session.created', session: session('s2', { state: 'running' }) });
    bus.publish(spawn('s2'));
    expect(t.list().find((a) => a.ref === 'sub:t1')).toMatchObject({ sessionId: 's2', status: 'running' });
    t.stop();
    bus.publish({ t: 'agent.finished', sessionId: 's2', agentRef: 'sub:t1' });
    expect(t.list().find((a) => a.ref === 'sub:t1')!.status).toBe('running');
  });
});
