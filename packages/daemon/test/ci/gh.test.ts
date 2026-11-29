import { describe, it, expect } from 'vitest';
import { execGh, parsePrView, parseStatuses, prOfText, prTargetOf } from '../../src/ci/gh.ts';

describe('prOfText', () => {
  it('takes the last PR URL gh printed', () => {
    expect(prOfText('remote: \nhttps://github.com/acme/web-app/pull/65')).toEqual(
      { repo: 'acme/web-app', number: 65, url: 'https://github.com/acme/web-app/pull/65' });
    expect(prOfText('see https://github.com/a/b/pull/1 then https://github.com/a/b.c/pull/2\n')).toMatchObject({ repo: 'a/b.c', number: 2 });
    expect(prOfText('a pull request for branch "x" already exists')).toBeNull();
  });
});

describe('prTargetOf', () => {
  it('dir of the pr sub-command; branch from --head, else from push -u', () => {
    expect(prTargetOf('cd "/r/wt" && git push -q -u origin feat/a && gh pr create --fill', '/r')).toEqual({ dir: '/r/wt', branch: 'feat/a' });
    expect(prTargetOf('gh pr create --base release/staging --head feat/b --fill', '/r')).toEqual({ dir: '/r', branch: 'feat/b' });
    expect(prTargetOf('gh pr create -H feat/c', '/r')).toEqual({ dir: '/r', branch: 'feat/c' });
    expect(prTargetOf('gh pr create --fill', '/r')).toEqual({ dir: '/r', branch: null });
    expect(prTargetOf('git push -u origin HEAD', '/r')).toEqual({ dir: '/r', branch: null });
  });
});

describe('parsePrView', () => {
  it('reads state, base and merge commit', () => {
    const v = parsePrView(JSON.stringify({ number: 64, url: 'https://github.com/acme/x/pull/64', baseRefName: 'release/staging', state: 'MERGED',
      mergedAt: '2026-10-01T07:54:22Z', mergeCommit: { oid: '516d2e3abc' } }));
    expect(v).toEqual({ state: 'MERGED', ref: { repo: 'acme/x', number: 64, url: 'https://github.com/acme/x/pull/64' }, base: 'release/staging',
      mergeSha: '516d2e3abc', mergedAt: '2026-10-01T07:54:22Z' });
    expect(parsePrView(JSON.stringify({ number: 1, url: 'https://github.com/a/b/pull/1', baseRefName: 'main', state: 'OPEN', mergedAt: null, mergeCommit: null })))
      .toMatchObject({ state: 'OPEN', mergeSha: null, mergedAt: null });
    expect(parsePrView('not json')).toBeNull();
  });
});

describe('parseStatuses', () => {
  const st = (context: string, state: string, at: string, over: Record<string, unknown> = {}) =>
    ({ context, state, created_at: at, description: `${context} ${state}`, target_url: `http://ci/${context}/${at}`, ...over });
  it('null when there are no statuses yet', () => {
    expect(parseStatuses('[]')).toBeNull();
    expect(parseStatuses('oops')).toBeNull();
  });
  it('latest per context (list is newest first); pending while any is pending; started = earliest', () => {
    const s = parseStatuses(JSON.stringify([st('continuous-integration/jenkins/branch', 'pending', '2026-10-01T08:32:13Z'),
      st('continuous-integration/jenkins/branch', 'pending', '2026-10-01T08:30:40Z')]));
    expect(s).toEqual({ state: 'pending', desc: 'continuous-integration/jenkins/branch pending', url: 'http://ci/continuous-integration/jenkins/branch/2026-10-01T08:32:13Z',
      startedAt: '2026-10-01T08:30:40Z', finishedAt: null });
  });
  it('success once every latest status succeeded; finished = newest latest', () => {
    const s = parseStatuses(JSON.stringify([st('continuous-integration/jenkins/branch', 'success', '2026-10-01T08:35:21Z', { description: 'This commit looks good' }),
      st('continuous-integration/jenkins/branch', 'pending', '2026-10-01T08:30:40Z')]));
    expect(s).toMatchObject({ state: 'success', desc: 'This commit looks good', startedAt: '2026-10-01T08:30:40Z', finishedAt: '2026-10-01T08:35:21Z' });
  });
  it('failure/error wins; the Jenkins context gives url/desc', () => {
    const s = parseStatuses(JSON.stringify([st('lint', 'success', '2026-10-01T08:31:00Z'), st('continuous-integration/jenkins/branch', 'failure', '2026-10-01T08:33:00Z'),
      st('continuous-integration/jenkins/branch', 'pending', '2026-10-01T08:30:00Z')]));
    expect(s).toMatchObject({ state: 'failure', desc: 'continuous-integration/jenkins/branch failure', finishedAt: '2026-10-01T08:33:00Z' });
    expect(parseStatuses(JSON.stringify([st('x', 'error', '2026-10-01T08:31:00Z')]))!.state).toBe('error');
  });
});

describe('parseStatuses without contexts', () => {
  it('statuses lacking a context → null (nothing to evaluate)', () => {
    expect(parseStatuses(JSON.stringify([{ state: 'success', created_at: '2026-10-01T08:31:00Z' }]))).toBeNull();
  });
});

describe('execGh', () => {
  it('resolves with the exit code and output, never rejects', async () => {
    const ok = await execGh({ command: process.execPath, args: ['-e', 'console.log("hi"); console.error("e"); process.exit(3)'] })([], process.cwd());
    expect(ok).toEqual({ code: 3, stdout: 'hi\n', stderr: 'e\n' });
    const missing = await execGh({ command: '/nonexistent/gh', args: [] })(['pr'], process.cwd());
    expect(missing.code).toBe(-1);
    expect(missing.stderr).toMatch(/ENOENT/);
  });
});
