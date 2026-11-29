import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import type { AppEventBody, LineUnit, SessionDTO, SessionLineDTO } from '@af/shared';
import { openDb, type Db } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';
import { CiRepo } from '../../src/store/ci.ts';
import { CiTracker, NO_CI_MS, OPEN_MS, PENDING_MS, WATCH_MS } from '../../src/ci/tracker.ts';
import type { GhResult } from '../../src/ci/gh.ts';

const ROOT = mkdtempSync(join(tmpdir(), 'ci-tracker-'));
const WT = join(ROOT, 'wt');
mkdirSync(WT);
const T0 = Date.parse('2026-10-01T08:00:00Z');
let db: Db, repo: Repo, ci: CiRepo, now: number, calls: { args: string[]; cwd: string }[], changed: string[];
let reply: (args: string[], cwd: string) => GhResult;
const ok = (j: unknown): GhResult => ({ code: 0, stdout: JSON.stringify(j), stderr: '' });
const URL7 = 'https://github.com/acme/x/pull/7';
const view = (state: string, over: Record<string, unknown> = {}) =>
  ok({ number: 7, url: URL7, baseRefName: 'release/staging', state, mergedAt: state === 'MERGED' ? '2026-10-01T08:10:00Z' : null,
    mergeCommit: state === 'MERGED' ? { oid: 'abc' } : null, ...over });
const status = (state: string, at: string) => ({ context: 'continuous-integration/jenkins/branch', state, created_at: at, description: `d ${state}`, target_url: 'http://jenkins/job/79/' });

const session = (): SessionDTO => ({
  id: 's1', projectId: repo.upsertProject('/r').id, sliceId: null, cwd: ROOT, claudeSessionId: null, runner: 'cli', state: 'idle', title: 't',
  tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false,
  createdAt: new Date(T0).toISOString(), updatedAt: new Date(T0).toISOString(),
});
/** A `pr` Bash call (+ its result) at `at`; returns its seq. */
function prCall(command: string, result: string | null, at = new Date(T0).toISOString(), id = `tu${Math.random()}`): number {
  const seq = repo.insertEvent({ t: 'tool.called', sessionId: 's1', agentRef: 'main', toolUseId: id, name: 'Bash', input: { command } } as AppEventBody, at);
  if (result !== null) repo.insertEvent({ t: 'tool.result', sessionId: 's1', agentRef: 'main', toolUseId: id, ok: true, summary: result } as AppEventBody, at);
  return seq;
}
const rocket = (prSeqs: number[], over: Partial<LineUnit> = {}): LineUnit =>
  ({ id: 'rocket:idea:1', kind: 'rocket', title: 'R', parentId: 'idea:1', rootId: 'idea:1', station: 'delivered', state: 'done', since: null, outcome: 'pr', prSeqs, ...over });
const line = (units: LineUnit[]): SessionLineDTO =>
  ({ sessionId: 's1', mode: 'chat', units, workers: [], asks: [], recent: [], warning: null, updatedAt: '' });
const make = () => new CiTracker({ repo, ci, gh: async (args, cwd) => { calls.push({ args, cwd }); return reply(args, cwd); },
  onChange: (sid) => changed.push(sid), now: () => now, ghCwd: '/tmp' });
const prOf = (t: CiTracker, seqs: number[], over: Partial<LineUnit> = {}) => t.decorate(line([rocket(seqs, over)])).units[0];

beforeEach(() => {
  db = openDb(':memory:'); repo = new Repo(db); ci = new CiRepo(db); now = T0; calls = []; changed = [];
  repo.insertSession(session());
  reply = () => ({ code: 1, stdout: '', stderr: 'unexpected' });
});

describe('CiTracker', () => {
  it('URL in the result: open → merged → pending → success, rocket outcome pr → merged', async () => {
    const seq = prCall('git push -u origin feat/a && gh pr create --fill', 'remote:\nhttps://github.com/acme/x/pull/7');
    const t = make();
    expect(prOf(t, [seq]).prs).toBeUndefined();          // registered, not resolved yet
    reply = (a) => (a[0] === 'pr' ? view('OPEN') : ok([]));
    await t.tick();                                       // resolves the call from the result, then polls the PR in the same tick
    expect(changed).toContain('s1');
    expect(prOf(t, [seq]).prs).toEqual([{ repo: 'acme/x', number: 7, url: URL7, base: 'release/staging', ci: 'open', since: null, finishedAt: null, buildUrl: null, desc: null }]);
    expect(calls[0].args).toEqual(['pr', 'view', URL7, '--json', 'number,url,baseRefName,state,mergedAt,mergeCommit']);
    expect(calls[0].cwd).toBe('/tmp');

    now += OPEN_MS;
    reply = (a) => (a[0] === 'pr' ? view('MERGED') : ok([status('pending', '2026-10-01T08:10:30Z')]));
    await t.tick();                                       // sees MERGED, then the statuses in the same tick
    const merged = prOf(t, [seq]);
    expect(merged.outcome).toBe('merged');
    expect(merged.prs![0]).toMatchObject({ ci: 'pending', since: '2026-10-01T08:10:30Z', buildUrl: 'http://jenkins/job/79/' });
    expect(calls.at(-1)!.args).toEqual(['api', 'repos/acme/x/commits/abc/statuses?per_page=100']);

    now += PENDING_MS;
    reply = () => ok([status('success', '2026-10-01T08:15:11Z'), status('pending', '2026-10-01T08:10:30Z')]);
    await t.tick();
    expect(prOf(t, [seq]).prs![0]).toMatchObject({ ci: 'success', since: '2026-10-01T08:10:30Z', finishedAt: '2026-10-01T08:15:11Z', desc: 'd success' });
    const n = calls.length;
    now += 10 * PENDING_MS;
    await t.tick();
    expect(calls.length).toBe(n);                         // done: no more polls
  });

  it('merged before any status: pending, then no-ci after 10 minutes', async () => {
    const seq = prCall('gh pr create --fill', URL7);
    const t = make(); prOf(t, [seq]);
    reply = (a) => (a[0] === 'pr' ? view('MERGED') : ok([]));
    await t.tick();
    expect(prOf(t, [seq]).prs![0].ci).toBe('pending');
    now = Date.parse('2026-10-01T08:10:00Z') + NO_CI_MS + 1;
    await t.tick();
    expect(prOf(t, [seq]).prs![0].ci).toBe('no-ci');
  });

  it('closed without merge stops; open past 7 days stops', async () => {
    const a = prCall('gh pr create', URL7);
    const t = make(); prOf(t, [a]);
    reply = () => view('CLOSED');
    await t.tick();
    expect(prOf(t, [a]).prs![0].ci).toBe('closed');
    const b = prCall('gh pr create', 'https://github.com/acme/x/pull/8');
    prOf(t, [b]);
    reply = () => view('OPEN', { number: 8, url: 'https://github.com/acme/x/pull/8' });
    await t.tick();
    now += WATCH_MS + 1;
    await t.tick();
    const n = calls.length;
    now += OPEN_MS;
    await t.tick();
    expect(calls.length).toBe(n);
    expect(ci.getPr('acme/x', 8)!.done).toBe(true);
  });

  it('no URL in the result → gh pr view <branch> in the command dir; not found 3 times → none', async () => {
    const seq = prCall(`cd ${WT} && git push -u origin feat/b && gh pr create --fill`, 'Enumerating objects: 5, done.\n…');
    const t = make(); prOf(t, [seq]);
    reply = () => view('OPEN');
    await t.tick();
    expect(calls[0]).toEqual({ args: ['pr', 'view', 'feat/b', '--json', 'number,url,baseRefName,state,mergedAt,mergeCommit'], cwd: WT });
    expect(prOf(t, [seq]).prs![0]).toMatchObject({ number: 7, ci: 'open' });

    const lost = prCall('gh pr create --fill', 'error: something');
    prOf(t, [lost]);
    reply = () => ({ code: 1, stdout: '', stderr: 'no pull requests found for branch "x"' });
    for (let i = 0; i < 5; i++) { await t.tick(); now += 15 * 60_000; }
    expect(ci.getCall('s1', lost)!.status).toBe('none');
  });

  it('result not arrived yet: stays pending without spending an attempt, then resolves', async () => {
    const seq = prCall('git push && gh pr create --fill', null, new Date(T0).toISOString(), 'tuX');
    const t = make(); prOf(t, [seq]);
    reply = () => view('OPEN');
    await t.tick();
    expect(calls).toEqual([]);
    expect(ci.getCall('s1', seq)).toMatchObject({ status: 'pending', attempts: 0 });
    repo.insertEvent({ t: 'tool.result', sessionId: 's1', agentRef: 'main', toolUseId: 'tuX', ok: true, summary: URL7 } as AppEventBody, new Date(T0).toISOString());
    now += PENDING_MS;
    await t.tick();
    expect(ci.getCall('s1', seq)!.status).toBe('found');
    expect(prOf(t, [seq]).prs![0]).toMatchObject({ number: 7, ci: 'open' });
  });

  it('two calls, one PR → one LinePr', async () => {
    const a = prCall('git push -u origin feat/a', 'https://github.com/acme/x/pull/7');
    const b = prCall('gh pr create --fill', URL7);
    const t = make(); prOf(t, [a, b]);
    reply = () => view('OPEN');
    await t.tick();
    expect(prOf(t, [a, b]).prs).toHaveLength(1);
  });

  it('a pr command older than 7 days is never watched', async () => {
    const seq = prCall('gh pr create', URL7, new Date(T0 - WATCH_MS - 1).toISOString());
    const t = make();
    expect(prOf(t, [seq]).prs).toBeUndefined();
    await t.tick();
    expect(calls).toEqual([]);
    expect(ci.getCall('s1', seq)!.status).toBe('none');
  });

  it('gh fails → backoff + line warning; cleared after a success', async () => {
    const seq = prCall('gh pr create', URL7);
    const t = make(); prOf(t, [seq]);
    reply = () => ({ code: 4, stdout: '', stderr: 'To get started with GitHub CLI, please run:  gh auth login\n' });
    await t.tick();
    expect(t.decorate(line([rocket([seq])])).warning).toBe('CI: To get started with GitHub CLI, please run:  gh auth login');
    const n = calls.length;
    now += 30_000; await t.tick();
    expect(calls.length).toBe(n);                         // backoff 60 s not elapsed
    now += 31_000;
    reply = () => view('OPEN');
    await t.tick();
    expect(t.decorate(line([rocket([seq])])).warning).toBeNull();
  });

  it('restart resumes a pending PR from the DB', async () => {
    const seq = prCall('gh pr create', URL7);
    const t = make(); prOf(t, [seq]);
    reply = (a) => (a[0] === 'pr' ? view('MERGED') : ok([status('pending', '2026-10-01T08:10:30Z')]));
    await t.tick();
    const t2 = make();                                    // same DB, new tracker
    now += PENDING_MS;
    reply = () => ok([status('success', '2026-10-01T08:15:11Z'), status('pending', '2026-10-01T08:10:30Z')]);
    await t2.tick();
    expect(prOf(t2, [seq]).prs![0].ci).toBe('success');
  });

  it('outcome upgrade only from pr; units without prSeqs untouched', async () => {
    const seq = prCall('gh pr create', URL7);
    const t = make(); prOf(t, [seq]);
    reply = (a) => (a[0] === 'pr' ? view('MERGED') : ok([]));
    await t.tick();
    expect(prOf(t, [seq], { outcome: 'released' }).outcome).toBe('released');
    const plain = { ...rocket([]), prSeqs: undefined };
    expect(t.decorate(line([plain])).units[0]).toEqual(plain);
  });

  it('fallback gh failing (not "not found"): stays pending past the try limit, warns on the line, resolves once gh works', async () => {
    const seq = prCall(`cd ${WT} && git push -u origin feat/b && gh pr create --fill`, 'Enumerating objects: 5, done.\n…');
    const t = make(); prOf(t, [seq]);
    reply = () => ({ code: 1, stdout: '', stderr: 'gh: To get started with GitHub CLI, please run: gh auth login' });
    for (let i = 0; i < 8; i++) { await t.tick(); now += 15 * 60_000; }
    expect(ci.getCall('s1', seq)).toMatchObject({ status: 'pending', attempts: 0 });
    expect(t.decorate(line([rocket([seq])])).warning).toMatch(/^CI: gh: To get started/);
    reply = (a) => (a[0] === 'pr' ? view('OPEN') : ok([]));
    await t.tick();
    expect(ci.getCall('s1', seq)!.status).toBe('found');
    expect(prOf(t, [seq]).prs![0]).toMatchObject({ number: 7 });
  });

  it('fallback gh failing for longer than the watch window → none', async () => {
    const seq = prCall('gh pr create --fill', 'x');
    const t = make(); prOf(t, [seq]);
    reply = () => ({ code: -1, stdout: '', stderr: 'spawn gh ENOENT' });
    await t.tick();
    now += WATCH_MS + 1;
    await t.tick();
    expect(ci.getCall('s1', seq)!.status).toBe('none');
  });

  it('a summary cut inside the PR number is not a PR URL → falls back to gh pr view', async () => {
    const seq = prCall('git push -u origin feat/c && gh pr create --fill', 'x'.repeat(370) + ' https://github.com/a/b/pull/6…');
    const t = make(); prOf(t, [seq]);
    reply = () => view('OPEN');
    await t.tick();
    expect(calls[0].args.slice(0, 3)).toEqual(['pr', 'view', 'feat/c']);
    expect(ci.getCall('s1', seq)).toMatchObject({ status: 'found', repo: 'acme/x', number: 7 });
  });

  it('fallback ignores an older closed/merged PR of a reused branch name', async () => {
    const at = new Date(T0).toISOString();
    const a = prCall('git push -u origin feat/d && gh pr create', 'x', at);
    const t = make(); prOf(t, [a]);
    reply = () => view('MERGED', { mergedAt: '2026-09-01T00:00:00Z' });
    await t.tick();
    expect(ci.getCall('s1', a)).toMatchObject({ status: 'pending', attempts: 1 });
    const b = prCall('git push -u origin feat/e && gh pr create', 'x', at);
    prOf(t, [b]);
    reply = () => view('CLOSED');
    await t.tick();
    expect(ci.getCall('s1', b)).toMatchObject({ status: 'pending', attempts: 1 });
    const c = prCall('git push -u origin feat/f && gh pr create', 'x', at);
    prOf(t, [c]);
    reply = (args) => (args[0] === 'pr' ? view('MERGED', { mergedAt: '2026-10-01T08:05:00Z' }) : ok([]));
    await t.tick();
    expect(ci.getCall('s1', c)!.status).toBe('found');
  });

  it('a PR whose polls keep failing stops being polled after the watch window', async () => {
    const seq = prCall('gh pr create', URL7);
    const t = make(); prOf(t, [seq]);
    reply = () => ({ code: 1, stdout: '', stderr: 'boom' });
    await t.tick();
    expect(ci.getPr('acme/x', 7)).toMatchObject({ done: false, fails: 1 });
    now += WATCH_MS + 1;
    await t.tick();
    expect(ci.getPr('acme/x', 7)!.done).toBe(true);
  });

  it('lookup dir gone (removed worktree): none at once, no gh call, no warning', async () => {
    const seq = prCall('cd /nonexistent/wt && git push -u origin feat/x', 'Enumerating objects…');
    const t = make(); prOf(t, [seq]);
    await t.tick();
    expect(calls).toEqual([]);
    expect(ci.getCall('s1', seq)!.status).toBe('none');
    expect(t.decorate(line([rocket([seq])])).warning).toBeNull();
  });

  it('a working lookup clears the warning a failed lookup raised', async () => {
    const seq = prCall('gh pr create --fill', 'x');
    const t = make(); prOf(t, [seq]);
    reply = () => ({ code: -1, stdout: '', stderr: 'spawn gh ENOENT' });
    await t.tick();
    expect(t.decorate(line([rocket([seq])])).warning).toMatch(/^CI: /);
    changed.length = 0;
    reply = () => ({ code: 1, stdout: '', stderr: 'no pull requests found for branch "x"' });
    now += 15 * 60_000;
    await t.tick();
    expect(changed).toContain('s1');
    expect(t.decorate(line([rocket([seq])])).warning).toBeNull();
  });
});
