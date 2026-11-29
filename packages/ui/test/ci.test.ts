import { describe, it, expect } from 'vitest';
import type { LinePr } from '@af/shared';
import { buildNo, ciSublabel, CI_VIEW, worstPr } from '../src/line/ci.ts';

const P = (ci: LinePr['ci'], over: Partial<LinePr> = {}): LinePr => ({ repo: 'a/b', number: 1, url: 'https://github.com/a/b/pull/1', base: 'release/staging',
  ci, since: null, finishedAt: null, buildUrl: null, desc: null, ...over });
const NOW = Date.parse('2026-10-01T08:13:00Z');

describe('ci view', () => {
  it('worst state wins', () => {
    expect(worstPr([P('success'), P('pending', { number: 2 })])!.number).toBe(2);
    expect(worstPr([P('pending'), P('failure', { number: 3 })])!.number).toBe(3);
    expect(worstPr([P('closed'), P('open', { number: 4 })])!.number).toBe(4);
    expect(worstPr([P('no-ci'), P('success', { number: 5 })])!.number).toBe(5);
    expect(worstPr([])).toBeNull();
    expect(worstPr(undefined)).toBeNull();
  });
  it('tags and tones per state', () => {
    expect(CI_VIEW.open).toMatchObject({ tag: 'PR ○', tone: 'idle' });
    expect(CI_VIEW.pending).toMatchObject({ tag: 'MRG ●', tone: 'ask' });
    expect(CI_VIEW.success).toMatchObject({ tag: 'MRG ✓', tone: 'done' });
    expect(CI_VIEW.failure).toMatchObject({ tag: 'MRG ✗', tone: 'error' });
    expect(CI_VIEW.error).toMatchObject({ tag: 'MRG ✗', tone: 'error' });
    expect(CI_VIEW['no-ci']).toMatchObject({ tag: 'MRG –', tone: 'idle' });
    expect(CI_VIEW.closed).toMatchObject({ tag: 'PR', tone: 'idle' });
  });
  it('sublabels', () => {
    expect(ciSublabel(P('open'), NOW)).toBe('awaiting merge');
    expect(ciSublabel(P('pending', { since: '2026-10-01T08:10:00Z' }), NOW)).toBe('CI (3m 0s)');
    expect(ciSublabel(P('success', { since: '2026-10-01T08:10:30Z', finishedAt: '2026-10-01T08:15:11Z' }), NOW)).toBe('CI ✓ (4m 41s)');
    expect(ciSublabel(P('failure', { since: '2026-10-01T08:10:00Z', finishedAt: '2026-10-01T08:12:10Z' }), NOW)).toBe('CI ✗ (2m 10s)');
    expect(ciSublabel(P('no-ci'), NOW)).toBe('merged');
    expect(ciSublabel(P('closed'), NOW)).toBe('closed');
    expect(ciSublabel(P('pending'), NOW)).toBe('CI');
  });
  it('build number from the Jenkins URL', () => {
    expect(buildNo('http://ci.example.com/job/AIDLC/job/web-app/job/release%252Fstaging/79/display/redirect')).toBe('79');
    expect(buildNo('http://ci/x')).toBeNull();
    expect(buildNo(null)).toBeNull();
  });
});
