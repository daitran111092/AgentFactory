import { describe, it, expect } from 'vitest';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { CiRepo, type PrCall, type PrWatch } from '../src/store/ci.ts';

const call = (over: Partial<PrCall> = {}): PrCall =>
  ({ sessionId: 's1', callSeq: 10, repo: null, number: null, status: 'pending', attempts: 0, nextTryAt: 100, createdAt: 50, ...over });
const pr = (over: Partial<PrWatch> = {}): PrWatch => ({
  repo: 'acme/x', number: 7, url: 'https://github.com/acme/x/pull/7', base: null, prState: 'open', mergeSha: null, mergedAt: null,
  ciState: null, ciDesc: null, ciUrl: null, ciStartedAt: null, ciFinishedAt: null, done: false, nextPollAt: 100, fails: 0, createdAt: 50, ...over,
});

describe('CiRepo', () => {
  it('deleting a session removes its pr_calls', () => {
    const db = openDb(':memory:'); const repo = new Repo(db); const ci = new CiRepo(db);
    ci.putCall(call()); ci.putCall(call({ sessionId: 's2' }));
    repo.deleteSession('s1');
    expect(ci.getCall('s1', 10)).toBeUndefined();
    expect(ci.getCall('s2', 10)).toBeDefined();
  });
  it('round-trips calls and lists the due pending ones', () => {
    const ci = new CiRepo(openDb(':memory:'));
    ci.putCall(call());
    ci.putCall(call({ callSeq: 11, nextTryAt: 300 }));
    ci.putCall(call({ callSeq: 12, status: 'none' }));
    expect(ci.getCall('s1', 10)).toEqual(call());
    expect(ci.dueCalls(200).map((c) => c.callSeq)).toEqual([10]);
    ci.putCall(call({ status: 'found', repo: 'acme/x', number: 7 }));
    ci.putCall(call({ sessionId: 's2', status: 'found', repo: 'acme/x', number: 7 }));
    expect(ci.dueCalls(200)).toEqual([]);
    expect(ci.sessionsOfPr('acme/x', 7).sort()).toEqual(['s1', 's2']);
  });
  it('round-trips PRs (done as boolean) and lists the due ones', () => {
    const ci = new CiRepo(openDb(':memory:'));
    ci.putPr(pr());
    ci.putPr(pr({ number: 8, done: true }));
    ci.putPr(pr({ number: 9, nextPollAt: 500 }));
    expect(ci.getPr('acme/x', 7)).toEqual(pr());
    expect(ci.getPr('acme/x', 8)!.done).toBe(true);
    expect(ci.duePrs(200).map((p) => p.number)).toEqual([7]);
  });
});

describe('Repo.toolResult', () => {
  it('finds the result of one tool use in a session', () => {
    const repo = new Repo(openDb(':memory:'));
    repo.insertEvent({ t: 'tool.result', sessionId: 's1', agentRef: 'main', toolUseId: 'tu1', ok: true, summary: 'https://github.com/a/b/pull/3' }, '2026-10-01T00:00:00Z');
    repo.insertEvent({ t: 'tool.result', sessionId: 's2', agentRef: 'main', toolUseId: 'tu1', ok: false, summary: 'other' }, '2026-10-01T00:00:00Z');
    expect(repo.toolResult('s1', 'tu1')).toEqual({ ok: true, summary: 'https://github.com/a/b/pull/3' });
    expect(repo.toolResult('s1', 'nope')).toBeUndefined();
  });
});
