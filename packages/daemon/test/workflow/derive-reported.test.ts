import { describe, it, expect } from 'vitest';
import type { AppEvent, ReportTool } from '@af/shared';
import { checkReport, reduceReports, reportedUnits, reportWarning, statusOf, type Work } from '../../src/workflow/derive-reported.ts';

let seq = 0;
const rep = (tool: ReportTool, input: Record<string, unknown>): AppEvent =>
  ({ t: 'line.reported', sessionId: 's1', tool, input, seq: ++seq, at: `2026-10-04T03:${String(seq % 60).padStart(2, '0')}:00Z` });
const yes = () => true;
const SPEC = '/r/aidlc-docs/construction/U7/intent.md';
const PLAN = '/r/aidlc-docs/construction/U7/plans/code-generation-plan.md';
const tasks = (...ids: string[]) => rep('tasks', { tasks: ids.map((id) => ({ id, title: `Task ${id}` })) });

describe('reduceReports', () => {
  it('folds one work from brainstorm to tasks', () => {
    const w = reduceReports([
      rep('step', { step: 'brainstorm', title: 'WEB-328', new: true }),
      rep('step', { step: 'spec', spec: SPEC }),
      rep('step', { step: 'plan', plan: PLAN }),
      tasks('T1', 'T2'),
      rep('step', { step: 'build' }),
      rep('task', { id: 'T1', state: 'implement' }),
      rep('task', { id: 'T1', state: 'fix' }),
      rep('task', { id: 'T1', state: 'review' }),
      rep('task', { id: 'T1', state: 'fix', note: 'round 2' }),
    ]);
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ key: 'W1', title: 'WEB-328', step: 'build', specs: [SPEC], plan: PLAN });
    expect(w[0].tasks).toEqual([
      expect.objectContaining({ id: 'T1', state: 'fix', fixRounds: 2, note: 'round 2' }),
      { id: 'T2', title: 'Task T2', state: 'queued', fixRounds: 0, since: null },
    ]);
  });

  it('new:true opens W2; re-declaring tasks keeps states by id', () => {
    const w = reduceReports([
      rep('step', { step: 'build', title: 'A', new: true }), tasks('T1', 'T2'), rep('task', { id: 'T1', state: 'done' }),
      tasks('T1', 'T3'),
      rep('step', { step: 'finish', outcome: 'merged' }),
      rep('step', { step: 'spec', spec: SPEC, title: 'B', new: true }),
    ]);
    expect(w.map((x) => `${x.key}:${x.step}`)).toEqual(['W1:finish', 'W2:spec']);
    expect(w[0].outcome).toBe('merged');
    expect(w[0].tasks.map((t) => `${t.id}:${t.state}`)).toEqual(['T1:done', 'T3:queued']);
  });

  it('a done task dropped by a re-declared tasks disappears', () => {
    const w = reduceReports([rep('step', { step: 'build', title: 'A', new: true }), tasks('T1', 'T2'), rep('task', { id: 'T1', state: 'done' }), tasks('T2')]);
    expect(w[0].tasks.map((t) => `${t.id}:${t.state}`)).toEqual(['T2:queued']);
    expect(reportedUnits(w, {}, true).some((x) => x.unit.id === 'task:W1:T1')).toBe(false);
  });

  it('a finished work upgrades its outcome by finishing again', () => {
    const w = reduceReports([rep('step', { step: 'build', title: 'A', new: true }), rep('step', { step: 'finish', outcome: 'pr' }), rep('step', { step: 'finish', outcome: 'merged' }),
      rep('step', { step: 'finish', outcome: 'pr' })]);
    expect(w).toHaveLength(1);
    expect(w[0].outcome).toBe('merged');
    expect(reportedUnits(w, {}, true).at(-1)!.unit).toMatchObject({ id: 'rocket:W1', station: 'delivered', outcome: 'merged' });
  });

  it('outcome is stored only by finish', () => {
    const w = reduceReports([rep('step', { step: 'build', title: 'A', new: true, outcome: 'merged' })]);
    expect(w[0].outcome).toBeUndefined();
    expect(statusOf(w)).toBe('W1 "A" · build');
  });

  it('skips a stored report that is invalid now (the line still draws)', () => {
    const w = reduceReports([rep('task', { id: 'T9', state: 'done' }), rep('step', { step: 'brainstorm', title: 'A', new: true }), rep('step', { step: 'nope' })]);
    expect(w.map((x) => `${x.key}:${x.step}`)).toEqual(['W1:brainstorm']);
  });
});

describe('checkReport', () => {
  const open: Work[] = reduceReports([rep('step', { step: 'plan', plan: PLAN, title: 'A', new: true }), tasks('T1')]);
  const finishedPr: Work[] = reduceReports([rep('step', { step: 'build', title: 'A', new: true }), rep('step', { step: 'finish', outcome: 'pr' })]);
  it.each([
    [[], 'step', { step: 'spec', spec: SPEC }, /no open work/],
    [[], 'step', { step: 'brainstorm', new: true }, /needs a title/],
    [open, 'step', { step: 'spec', spec: SPEC }, /going back/],
    [open, 'step', { step: 'plan', plan: 'relative.md' }, /absolute path/],
    [open, 'step', { step: 'finish' }, /needs outcome/],
    [open, 'step', { step: 'later' }, /step must be one of/],
    [open, 'task', { id: 'T7', state: 'done' }, /unknown task T7; declared: T1/],
    [open, 'task', { id: 'T1', state: 'queued' }, /state must be one of/],
    [open, 'tasks', { tasks: [] }, /1\.\.100/],
    [open, 'tasks', { tasks: [{ id: 'T1', title: 'a' }, { id: 'T1', title: 'b' }] }, /duplicate task id T1/],
    [open, 'tasks', { tasks: Array.from({ length: 101 }, (_, n) => ({ id: `T${n}`, title: 't' })) }, /1\.\.100/],
    [reduceReports([rep('step', { step: 'finish', outcome: 'kept', title: 'A', new: true })]), 'task', { id: 'T1', state: 'done' }, /finished; use .*new:true/],
    [open, 'other', {}, /unknown report tool/],
    [finishedPr, 'step', { step: 'build' }, /finished; use .*new:true/],
    [finishedPr, 'step', { step: 'finish', outcome: 'pr' }, /already finished as pr/],
    [finishedPr, 'step', { step: 'finish', outcome: 'kept' }, /already finished as pr/],
    [open, 'step', { step: 'plan', title: 'x'.repeat(201) }, /title .*200/],
    [open, 'tasks', { tasks: [{ id: 'T1', title: 'x'.repeat(201) }] }, /title .*200/],
    [open, 'task', { id: 'T1', state: 'implement', note: 'x'.repeat(501) }, /note .*500/],
  ])('rejects %#', (works, tool, input, msg) => {
    expect(checkReport(works as Work[], tool as string, input as Record<string, unknown>, yes)).toMatch(msg as RegExp);
  });
  it('rejects a spec path that is not an existing .md file', () => {
    expect(checkReport(open, 'step', { step: 'build', spec: '/r/missing.md' }, () => false)).toMatch(/existing \.md file/);
  });
  it('accepts forward jumps, repeats and new:true at any step', () => {
    expect(checkReport(open, 'step', { step: 'finish', outcome: 'pr' }, yes)).toBeNull();
    expect(checkReport(open, 'step', { step: 'plan', plan: PLAN }, yes)).toBeNull();
    expect(checkReport(open, 'step', { step: 'spec', spec: SPEC, title: 'B', new: true }, yes)).toBeNull();
    expect(checkReport(open, 'task', { id: 'T1', state: 'implement', note: 'go' }, yes)).toBeNull();
    expect(checkReport(finishedPr, 'step', { step: 'finish', outcome: 'merged' }, yes)).toBeNull();
    expect(checkReport(open, 'task', { id: 'T1', state: 'implement', note: 'x'.repeat(500) }, yes)).toBeNull();
  });
});

describe('several specs in one work (e.g. a plan split into slices)', () => {
  const S = (n: number) => `/r/project-hub/delivery/slices/SLICE-00${n}/index.md`;
  const open = reduceReports([rep('step', { step: 'brainstorm', title: 'A', new: true })]);
  it('step spec accepts a list of paths, each an existing .md file, at most 50', () => {
    expect(checkReport(open, 'step', { step: 'spec', spec: [S(1), S(2)] }, yes)).toBeNull();
    expect(checkReport(open, 'step', { step: 'spec', spec: [] }, yes)).toMatch(/spec/);
    expect(checkReport(open, 'step', { step: 'spec', spec: [S(1), 'rel.md'] }, yes)).toMatch(/existing \.md file/);
    expect(checkReport(open, 'step', { step: 'spec', spec: [S(1), S(2)] }, (p) => p === S(1))).toMatch(/existing \.md file/);
    expect(checkReport(open, 'step', { step: 'spec', spec: Array.from({ length: 51 }, (_, n) => `/r/s${n}.md`) }, yes)).toMatch(/50/);
  });
  it('reports add their paths to the work, once each', () => {
    const w = reduceReports([rep('step', { step: 'brainstorm', title: 'A', new: true }), rep('step', { step: 'spec', spec: [S(1), S(2)] }),
      rep('step', { step: 'spec', spec: S(3) }), rep('step', { step: 'spec', spec: [S(2), S(4)] })]);
    expect(w[0].specs).toEqual([S(1), S(2), S(3), S(4)]);
  });
  it('one spec unit per path; the first keeps spec:W1, the plan hangs off it', () => {
    const w = reduceReports([rep('step', { step: 'spec', spec: [S(1), S(2), S(3)], title: 'A', new: true }), rep('step', { step: 'plan', plan: PLAN })]);
    const u = reportedUnits(w, {}, true);
    expect(u.map((x) => `${x.unit.id}@${x.unit.station}:${x.unit.state}<${x.unit.parentId}`)).toEqual([
      'idea:W1@brainstorm:done<null', 'spec:W1@spec:done<idea:W1', 'spec:W1:2@spec:done<idea:W1', 'spec:W1:3@spec:done<idea:W1', 'plan:W1@planned:waiting<spec:W1']);
    expect(u.map((x) => x.seq)).toEqual([...u.map((x) => x.seq)].sort((a, b) => a - b));
    expect(u[2].unit.path).toBe(S(2));
  });
  it('a dossier index H1 drops its "Dossier Index — " prefix', () => {
    const w = reduceReports([rep('step', { step: 'spec', spec: [S(1), S(2)], title: 'A', new: true })]);
    const u = reportedUnits(w, { [S(1)]: '# Dossier Index — SLICE-001: Nền tảng UI cho sitemap mới', [S(2)]: '# Dossier Index - SLICE-002: Cụm Về ACME' }, true);
    expect(u.slice(1).map((x) => x.unit.title)).toEqual(['SLICE-001: Nền tảng UI cho sitemap mới', 'SLICE-002: Cụm Về ACME']);
  });
});

describe('statusOf', () => {
  it('one line for the agent', () => {
    expect(statusOf([])).toBe('no work reported yet');
    const w = reduceReports([rep('step', { step: 'build', title: 'WEB-328', new: true }), tasks('T1', 'T2', 'T3'), rep('task', { id: 'T1', state: 'done' }), rep('task', { id: 'T2', state: 'implement' })]);
    expect(statusOf(w)).toBe('W1 "WEB-328" · build · 1/3 done · T2 implement');
  });
});

describe('reportedUnits', () => {
  const brief = (u: { unit: { id: string; station: string; state: string } }[]) => u.map((x) => `${x.unit.id}@${x.unit.station}:${x.unit.state}`);
  const files = { [SPEC]: '# UNIT-07 Metric Catalog', [PLAN]: '# UNIT-07 plan' };

  it('a work mid-build: idea/spec/plan done, tasks at their stations, titles from H1', () => {
    const w = reduceReports([rep('step', { step: 'plan', plan: PLAN, spec: SPEC, title: 'WEB-328', new: true }), tasks('T1', 'T2', 'T3'),
      rep('step', { step: 'build' }), rep('task', { id: 'T1', state: 'done' }), rep('task', { id: 'T2', state: 'implement' })]);
    const u = reportedUnits(w, files, true);
    expect(brief(u)).toEqual(['idea:W1@brainstorm:done', 'spec:W1@spec:done', 'plan:W1@planned:done',
      'task:W1:T1@assemble:done', 'task:W1:T2@implement:active', 'task:W1:T3@queued:waiting']);
    expect(u[1].unit.title).toBe('UNIT-07 Metric Catalog');
    expect(u[2].unit).toMatchObject({ title: 'UNIT-07 plan', total: 3, doneCount: 1, parentId: 'spec:W1', path: PLAN });
    expect(u[4].unit).toMatchObject({ tag: 'T2', parentId: 'plan:W1', rootId: 'idea:W1' });
    expect(u.map((x) => x.seq)).toEqual([...u.map((x) => x.seq)].sort((a, b) => a - b));
  });

  it('writing the plan: the spec is active at Plan; without a spec the idea is', () => {
    const a = reduceReports([rep('step', { step: 'spec', spec: SPEC, title: 'A', new: true }), rep('step', { step: 'plan' })]);
    expect(brief(reportedUnits(a, files, true))).toEqual(['idea:W1@brainstorm:done', 'spec:W1@plan:active']);
    expect(brief(reportedUnits(a, files, false))).toEqual(['idea:W1@brainstorm:done', 'spec:W1@plan:waiting']);
    const b = reduceReports([rep('step', { step: 'plan', title: 'B', new: true })]);
    expect(brief(reportedUnits(b, files, true))).toEqual(['idea:W1@plan:active']);
  });

  it('a missing file falls back to the basename; build without tasks has one implicit task', () => {
    const w = reduceReports([rep('step', { step: 'spec', spec: SPEC, title: 'A', new: true }), rep('step', { step: 'build' })]);
    const u = reportedUnits(w, {}, true);
    expect(u[1].unit.title).toBe('U7/intent');
    expect(brief(u)).toEqual(['idea:W1@brainstorm:done', 'spec:W1@spec:done', 'task:W1:build@implement:active']);
  });

  it('generic AI-DLC names get their unit folder; a plans/ file the folder above', () => {
    const w = reduceReports([rep('step', { step: 'plan', spec: SPEC, plan: PLAN, title: 'A', new: true })]);
    const u = reportedUnits(w, { [SPEC]: null, [PLAN]: 'no heading' }, true);
    expect(u.map((x) => x.unit.title)).toEqual(['A', 'U7/intent', 'U7/code-generation-plan']);
    const own = reduceReports([rep('step', { step: 'spec', spec: '/r/docs/specs/2026-10-04-x.md', title: 'B', new: true })]);
    expect(reportedUnits(own, {}, true)[1].unit.title).toBe('2026-10-04-x');
  });

  it('a superseded unfinished work waits; only the newest work is active', () => {
    const w = reduceReports([rep('step', { step: 'plan', plan: PLAN, title: 'A', new: true }), tasks('T1'), rep('step', { step: 'build' }), rep('task', { id: 'T1', state: 'implement' }),
      rep('step', { step: 'brainstorm', title: 'B', new: true })]);
    expect(brief(reportedUnits(w, files, true))).toEqual(['idea:W1@brainstorm:done', 'plan:W1@planned:done', 'task:W1:T1@implement:waiting', 'idea:W2@brainstorm:active']);
    const all = reduceReports([rep('step', { step: 'plan', plan: PLAN, title: 'A', new: true }), tasks('T1'), rep('step', { step: 'build' }), rep('task', { id: 'T1', state: 'done' }),
      rep('step', { step: 'brainstorm', title: 'B', new: true })]);
    expect(brief(reportedUnits(all, files, true))).toContain('rocket:W1@final:waiting');
  });

  it('all tasks done before build: no rocket yet', () => {
    const w = reduceReports([rep('step', { step: 'plan', plan: PLAN, title: 'A', new: true }), tasks('T1'), rep('task', { id: 'T1', state: 'done' })]);
    expect(brief(reportedUnits(w, files, true))).toEqual(['idea:W1@brainstorm:done', 'plan:W1@planned:done', 'task:W1:T1@assemble:done']);
  });

  it('all tasks done → rocket at final; finish → delivered with outcome; W2 fresh', () => {
    const base = [rep('step', { step: 'plan', plan: PLAN, title: 'A', new: true }), tasks('T1'), rep('step', { step: 'build' }), rep('task', { id: 'T1', state: 'done' })];
    expect(brief(reportedUnits(reduceReports(base), files, true)).at(-1)).toBe('rocket:W1@final:active');
    const two = reduceReports([...base, rep('step', { step: 'finish', outcome: 'merged' }), rep('step', { step: 'brainstorm', title: 'B', new: true })]);
    const u = reportedUnits(two, files, true);
    expect(u.find((x) => x.unit.id === 'rocket:W1')!.unit).toMatchObject({ station: 'delivered', state: 'done', outcome: 'merged', parentId: 'plan:W1', total: 1, doneCount: 1 });
    expect(brief(u).at(-1)).toBe('idea:W2@brainstorm:active');
  });
});

describe('reportWarning', () => {
  const skill = (s: string, at: string): AppEvent => ({ t: 'tool.called', sessionId: 's1', agentRef: 'main', toolUseId: `k${++seq}`, name: 'Skill', input: { skill: s }, seq, at });
  it('a lifecycle skill with no report after it for 2 minutes', () => {
    const r = rep('step', { step: 'brainstorm', title: 'A', new: true });
    const s = skill('superpowers:writing-plans', '2026-10-04T04:00:00Z');
    expect(reportWarning([r, s], '2026-10-04T04:01:59Z')).toBeNull();
    expect(reportWarning([r, s], '2026-10-04T04:02:00Z')).toBe('Agent has not reported step Plan');
    expect(reportWarning([r, s, rep('step', { step: 'plan' })], '2026-10-04T05:00:00Z')).toBeNull();
    expect(reportWarning([r, skill('superpowers:subagent-driven-development', '2026-10-04T04:00:00Z')], '2026-10-04T05:00:00Z')).toBe('Agent has not reported step Build');
  });
});
