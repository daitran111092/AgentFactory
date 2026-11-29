import { describe, it, expect } from 'vitest';
import type { LineUnit, SessionLineDTO } from '@af/shared';
import { LX, ROOT_COLORS, buildLineScene, lineChip, lineCounts, rootColor } from '../src/line/line-scene.ts';

const U = (id: string, kind: LineUnit['kind'], station: LineUnit['station'], state: LineUnit['state'], over: Partial<LineUnit> = {}): LineUnit =>
  ({ id, kind, title: `${kind} ${id}`, parentId: null, rootId: 'idea:1', station, state, since: null, ...over });
const L = (units: LineUnit[], over: Partial<SessionLineDTO> = {}): SessionLineDTO =>
  ({ sessionId: 's1', mode: 'superpowers', units, workers: [], asks: [], recent: [], warning: null, updatedAt: '2026-09-30T10:00:00Z', ...over });
const NOW = Date.parse('2026-09-30T10:05:00Z');
const byId = (s: ReturnType<typeof buildLineScene>) => Object.fromEntries(s.nodes.map((n) => [n.id, n]));

describe('colours / counts / chip', () => {
  it('root colours rotate by idea number', () => {
    expect(rootColor('idea:1')).toBe(ROOT_COLORS[1]);
    expect(rootColor('idea:7')).toBe(ROOT_COLORS[1]);
    expect(rootColor('idea:0')).toBe(ROOT_COLORS[0]);
  });
  it('counts and chip text by the newest open unit', () => {
    const idea = U('idea:1', 'idea', 'brainstorm', 'active');
    expect(lineChip(L([idea]))).toEqual({ text: '💡 Brainstorm', tone: 'run' });
    expect(lineChip(L([U('idea:1', 'idea', 'brainstorm', 'done'), U('spec:a', 'spec', 'spec', 'waiting')]))).toEqual({ text: '📄 Spec', tone: 'idle' });
    expect(lineChip(L([U('plan:p', 'plan', 'planned', 'waiting')]))?.text).toBe('📋 Plan');
    const building = [U('plan:p', 'plan', 'planned', 'done'), U('task:p#1', 'task', 'assemble', 'done', { parentId: 'plan:p' }),
      U('task:p#2', 'task', 'implement', 'active', { parentId: 'plan:p' })];
    expect(lineChip(L(building))).toEqual({ text: '⚙ 1/2', tone: 'run' });
    expect(lineChip(L([U('task:idea:1', 'task', 'implement', 'waiting', { parentId: 'idea:1' })]))?.text).toBe('⚙ Build');
    expect(lineChip(L([U('rocket:p', 'rocket', 'final', 'waiting')]))?.text).toBe('🔍 Final');
    expect(lineChip(L([U('rocket:p', 'rocket', 'finish', 'waiting')]))?.text).toBe('🏁 Finish');
    expect(lineChip(L([U('rocket:p', 'rocket', 'delivered', 'done', { outcome: 'released' }), U('rocket:q', 'rocket', 'delivered', 'done', { outcome: 'pr' })])))
      .toBeNull();   // delivered: no chip
    // Only finished ideas remain (plain talk, or every rocket confirmed and dropped): nothing worth a chip.
    expect(lineChip(L([U('idea:1', 'idea', 'brainstorm', 'done'), U('idea:2', 'idea', 'brainstorm', 'done')]))).toBeNull();
    expect(lineChip(L([]))).toEqual({ text: '💡 Brainstorm', tone: 'idle' });
    expect(lineCounts(L([idea, U('rocket:p', 'rocket', 'delivered', 'done')], { workers: [{ ref: 'sub:x', role: 'Explore', description: 'd', station: 'brainstorm' }] })))
      .toEqual({ ideas: 1, rockets: 1, active: 2 });
  });
});

describe('coordinator', () => {
  const main = (active: boolean) => ({ ref: 'main', role: 'Orchestration', description: active ? 'Đang xử lý' : 'Rảnh', station: 'plan' as const, active });
  it('sits centred above the whole line, tone by active', () => {
    for (const active of [true, false]) {
      const s = buildLineScene(L([U('idea:1', 'idea', 'brainstorm', 'waiting')], { workers: [main(active)] }), NOW);
      const m = byId(s)['agent:worker-main'];
      expect(m).toMatchObject({ kind: 'agent', label: 'ORCHESTRATION', w: 150, h: 120, tone: active ? 'run' : 'idle', running: active,
        sublabel: active ? 'Đang xử lý' : 'Rảnh', select: { kind: 'agent', sessionId: 's1', ref: 'main' } });
      expect(m.x).toBe(s.bounds.x + s.bounds.w / 2);
      const top = Math.min(...s.bands.map((b) => b.y0));
      // Machine-sized, high enough above the bands for its name and status underneath.
      expect(m.y + m.h / 2).toBe(top - 140);
      for (const n of s.nodes.filter((x) => x.id !== m.id)) expect(m.y + m.h / 2).toBeLessThan(n.y - n.h / 2);
      for (const b of s.bands) expect(m.y + m.h / 2).toBeLessThan(b.y0);
      expect(s.bounds.y).toBeLessThan(m.y - m.h / 2);
      const bottom = Math.max(...s.bands.map((b) => b.y1)) + 20;
      expect(s.bounds.y + s.bounds.h).toBe(bottom);
    }
  });
  it('an idle coordinator does not count as running', () => {
    expect(lineCounts(L([], { workers: [main(false)] })).active).toBe(0);
    expect(lineCounts(L([], { workers: [main(true)] })).active).toBe(1);
    // the running coordinator counts only when nothing else is running
    const sub = { ref: 'sub:x', role: 'Explore', description: 'd', station: 'plan' as const };
    expect(lineCounts(L([U('task:p#1', 'task', 'implement', 'active')], { workers: [main(true)] })).active).toBe(1);
    expect(lineCounts(L([], { workers: [main(true), sub] })).active).toBe(1);
    expect(lineChip(L([], { workers: [main(false)] }))?.tone).toBe('idle');
    expect(buildLineScene(L([], { workers: [main(false)] }), NOW).animated).toBe(false);
  });

  it('a running subagent animates the machine at its station, without its own node', () => {
    const n = byId(buildLineScene(L([], { workers: [{ ref: 'sub:x', role: 'Explore', description: 'd', station: 'review' }] }), NOW));
    expect(n['machine:ln-review']).toMatchObject({ running: true, tone: 'run' });
    expect(n['machine:ln-implement'].running).toBe(false);
    expect(n['agent:worker-sub:x']).toBeUndefined();
    const idle = byId(buildLineScene(L([], { workers: [{ ref: 'sub:x', role: 'Explore', description: 'd', station: 'review', active: false }] }), NOW));
    expect(idle['machine:ln-review'].running).toBe(false);
  });
});

describe('buildLineScene', () => {
  it('places units by station; consumed units are not drawn; fill by root', () => {
    const s = buildLineScene(L([
      U('idea:1', 'idea', 'brainstorm', 'done'),
      U('idea:2', 'idea', 'brainstorm', 'active', { rootId: 'idea:2' }),
      U('spec:a', 'spec', 'spec', 'waiting'),
      U('plan:p', 'plan', 'planned', 'done', { total: 3, doneCount: 1, title: 'Plan P' }),
      U('task:p#1', 'task', 'assemble', 'done', { parentId: 'plan:p' }),
      U('task:p#2', 'task', 'implement', 'active', { parentId: 'plan:p', since: '2026-09-30T10:02:30Z', title: 'Two' }),
      U('task:p#3', 'task', 'queued', 'waiting', { parentId: 'plan:p' }),
      U('rocket:q', 'rocket', 'delivered', 'done', { outcome: 'released' }),
    ], { workers: [{ ref: 'sub:x', role: 'Explore', description: 'Explore x', station: 'brainstorm' }], asks: [{ station: 'brainstorm', count: 2 }] }), NOW);
    const n = byId(s);
    expect(n['unit:idea:1']).toBeUndefined();
    expect(n['unit:task:p#1']).toBeUndefined();
    expect(n['unit:plan:p']).toBeUndefined();
    expect(n['unit:idea:2']).toMatchObject({ shape: 'circle', fill: ROOT_COLORS[2], tone: 'run', x: LX.brainstorm });
    expect(n['unit:spec:a']).toMatchObject({ shape: 'square', tone: 'idle' });
    expect(n['unit:spec:a'].x).toBeGreaterThan(LX.brainstorm);
    expect(n['unit:spec:a'].x).toBeLessThan(LX.plan);
    expect(n['unit:task:p#2']).toMatchObject({ shape: 'diamond', x: LX.impl, tag: 'T2' });
    expect(n['unit:task:p#3'].x).toBeLessThan(LX.impl);
    expect(n['unit:task:p#3'].x).toBeGreaterThan(LX.cut);
    expect(n['box:assemble-plan:p']).toMatchObject({ kind: 'box', label: '1/3', sublabel: 'Plan P' });
    expect(n['unit:rocket:q']).toMatchObject({ shape: 'rocket', tag: 'REL' });
    expect(n['unit:rocket:q'].x).toBeGreaterThan(LX.finish);
    expect(n['machine:ln-implement'].sublabel).toBe('Task 2 · Two · 2m 30s');
    expect(n['machine:ln-cut'].label).toBe('✂ SPLITTER');
    expect(n['machine:ln-assemble']).toMatchObject({ label: '🔧 ASSEMBLER', sublabel: '1 plans assembling' });
    expect(n['machine:ln-brainstorm']).toMatchObject({ badge: 2, tone: 'ask' }); // yellow = needs you wins over running
    expect(Object.keys(n).some((k) => k.startsWith('agent:worker-sub'))).toBe(false); // subagents aren't drawn
    expect(n['unit:task:p#2'].select).toEqual({ kind: 'unit', sessionId: 's1', id: 'task:p#2' });
    expect(s.bands.map((b) => b.phase)).toEqual(['ln-idea', 'ln-plan', 'ln-build', 'ln-check', 'ln-ship']);
    expect(s.animated).toBe(true);
  });

  it('queue overflow "+N" and dock grid rows', () => {
    const tasks = Array.from({ length: 9 }, (_, i) => U(`task:p#${i + 1}`, 'task', 'queued', 'waiting', { parentId: 'plan:p' }));
    const q = buildLineScene(L(tasks), NOW).nodes.filter((x) => x.kind === 'unit');
    expect(q.map((x) => x.tag)).toEqual(['T1', 'T2', 'T3', 'T4', 'T5', '+4']);
    expect(byId(buildLineScene(L(tasks), NOW))['machine:ln-assemble'].sublabel).toBe('idle');
    const rockets = Array.from({ length: 8 }, (_, i) => U(`rocket:${i}`, 'rocket', 'delivered', 'done', { outcome: 'merged' }));
    const d = byId(buildLineScene(L(rockets), NOW));
    expect(d['unit:rocket:6'].y).toBeGreaterThan(d['unit:rocket:0'].y);
  });

  it('a consumed backlog root (a Done item whose plan has a rocket) stays off the dock and out of the counts', () => {
    const units = [U('bl:aaaaaa', 'rocket', 'delivered', 'done', { rootId: 'bl:aaaaaa' }),
      U('plan:p', 'plan', 'planned', 'done', { parentId: 'bl:aaaaaa', rootId: 'bl:aaaaaa' }),
      U('rocket:p', 'rocket', 'delivered', 'done', { parentId: 'plan:p', rootId: 'bl:aaaaaa', outcome: 'merged' })];
    const d = byId(buildLineScene(L(units), NOW));
    expect(d['unit:bl:aaaaaa']).toBeUndefined();
    expect(d['unit:rocket:p']).toBeDefined();
    expect(d['dock:line-dock'].sublabel).toBe('1 rocket');
    expect(lineCounts(L(units)).rockets).toBe(1);
  });

  it('rockets at final / finish sit on those machines', () => {
    const n = byId(buildLineScene(L([U('rocket:a', 'rocket', 'final', 'active'), U('rocket:b', 'rocket', 'finish', 'waiting')]), NOW));
    expect(n['unit:rocket:a'].x).toBe(LX.final);
    expect(n['unit:rocket:b'].x).toBe(LX.finish);
    expect(n['machine:ln-final']).toMatchObject({ tone: 'run', running: true });
  });
});

describe('layout fit', () => {
  const band = (s: ReturnType<typeof buildLineScene>, p: string) => s.bands.find((b) => b.phase === p)!;
  it('fixer sits in the build band, reviewer in the check band', () => {
    const s = buildLineScene(L([]), NOW);
    const n = byId(s);
    const fx = n['machine:ln-fix'], rv = n['machine:ln-review'];
    expect(fx.x - fx.w / 2).toBeGreaterThanOrEqual(band(s, 'ln-build').x0);
    expect(fx.x + fx.w / 2).toBeLessThanOrEqual(band(s, 'ln-build').x1);
    expect(rv.x - rv.w / 2).toBeGreaterThanOrEqual(band(s, 'ln-check').x0);
    expect(rv.x + rv.w / 2).toBeLessThanOrEqual(band(s, 'ln-check').x1);
  });
  it('queue belt clears IMPLEMENTER', () => {
    const tasks = Array.from({ length: 9 }, (_, i) => U(`task:p#${i + 1}`, 'task', 'queued', 'waiting', { parentId: 'plan:p' }));
    const q = buildLineScene(L(tasks), NOW).nodes.filter((x) => x.kind === 'unit');
    expect(Math.max(...q.map((x) => x.x + x.w / 2))).toBeLessThan(LX.impl - 75);
  });
  it('planned belt clears SPLITTER', () => {
    const plans = Array.from({ length: 7 }, (_, i) => U(`plan:${i}`, 'plan', 'planned', 'waiting'));
    const q = buildLineScene(L(plans), NOW).nodes.filter((x) => x.kind === 'unit');
    expect(Math.max(...q.map((x) => x.x + x.w / 2))).toBeLessThan(LX.cut - 75);
  });
});

describe('source units', () => {
  it('unit tag wins; done outcome tag; stable colour for non-idea roots', () => {
    const s = buildLineScene(L([
      U('task:todo:0:0', 'task', 'implement', 'active', { tag: '#1' }),
      U('bl:/r/.backlogs/a.md#x', 'rocket', 'delivered', 'done', { rootId: 'bl:/r/.backlogs/a.md#x', outcome: 'done' }),
    ]), NOW);
    const n = byId(s);
    expect(n['unit:task:todo:0:0'].tag).toBe('#1');
    expect(n['unit:bl:/r/.backlogs/a.md#x'].tag).toBe('DONE');
    expect(rootColor('bl:/r/.backlogs/a.md#x')).toBe(rootColor('bl:/r/.backlogs/a.md#x'));
    expect(ROOT_COLORS).toContain(rootColor('bl:/r/.backlogs/a.md#x'));
  });

  it('F3: active machine sublabel — "Task n" only for ledger plan tasks; tracked by tag; backlog by short title', () => {
    const tc = byId(buildLineScene(L([U('task:task:2', 'task', 'implement', 'active', { tag: '#2', title: 'Wire it', since: '2026-09-30T10:03:00Z' })]), NOW));
    expect(tc['machine:ln-implement'].sublabel).toBe('#2 · 2m 0s');
    const todo = byId(buildLineScene(L([U('task:todo:1:0', 'task', 'implement', 'active', { tag: '#1', title: 'Fix bug' })]), NOW));
    expect(todo['machine:ln-implement'].sublabel).toBe('#1');
    const bl = byId(buildLineScene(L([U('bl:/r/.backlogs/a.md#x', 'task', 'implement', 'active', { rootId: 'bl:/r/.backlogs/a.md#x', title: 'Polish sidebar' })]), NOW));
    expect(bl['machine:ln-implement'].sublabel).toBe('Polish sidebar');
    const plan = byId(buildLineScene(L([U('task:/r/docs/plans/a.md#3', 'task', 'implement', 'active', { title: 'Three' })]), NOW));
    expect(plan['machine:ln-implement'].sublabel).toBe('Task 3 · Three');
  });

  it('F4: T<n> tag fallback only for ledger plan tasks', () => {
    const n = byId(buildLineScene(L([
      U('bl:/r/.backlogs/a.md#x', 'task', 'implement', 'active', { rootId: 'bl:/r/.backlogs/a.md#x' }),
      U('task:task:3', 'task', 'queued', 'waiting'),
      U('task:/r/docs/plans/a.md#2', 'task', 'queued', 'waiting'),
    ]), NOW));
    expect(n['unit:bl:/r/.backlogs/a.md#x'].tag).toBeUndefined();
    expect(n['unit:task:task:3'].tag).toBeUndefined();
    expect(n['unit:task:/r/docs/plans/a.md#2'].tag).toBe('T2');
  });

  it('parallel tasks: one sublabel names them all, the longest-running time (spec §6)', () => {
    const plan = byId(buildLineScene(L([
      U('task:/r/docs/plans/a.md#3', 'task', 'implement', 'active', { title: 'Three', since: '2026-09-30T10:03:00Z' }),
      U('task:/r/docs/plans/a.md#5', 'task', 'implement', 'active', { title: 'Five', since: '2026-09-30T10:00:00Z' }),
    ]), NOW));
    expect(plan['machine:ln-implement'].sublabel).toBe('Task 3, 5 · 2 in parallel · 5m 0s');
    // Review Focus 5: reported-line ids have no plan number — the reported id, never "Task null".
    const rep = byId(buildLineScene(L([
      U('task:W1:G2', 'task', 'implement', 'active', { title: 'Configure a metric (342-350)' }),
      U('task:W1:G4', 'task', 'implement', 'active', { title: 'Publish/versions/lifecycle (364-376)' }),
    ]), NOW));
    expect(rep['machine:ln-implement'].sublabel).toBe('G2, G4 · 2 in parallel');
    const one = byId(buildLineScene(L([U('task:/r/docs/plans/a.md#3', 'task', 'implement', 'active', { title: 'Three' })]), NOW));
    expect(one['machine:ln-implement'].sublabel).toBe('Task 3 · Three');            // one: unchanged
  });

  it('backlog units do not count as ideas nor drive the chip', () => {
    const bl = (key: string, kind: LineUnit['kind'], station: LineUnit['station'], state: LineUnit['state'], over: Partial<LineUnit> = {}) =>
      U(`bl:/r/.backlogs/a.md#${key}`, kind, station, state, { rootId: `bl:/r/.backlogs/a.md#${key}`, ...over });
    const units = [U('idea:1', 'idea', 'brainstorm', 'done'), U('rocket:idea:1', 'rocket', 'delivered', 'done', { outcome: 'released' }),
      bl('a', 'idea', 'brainstorm', 'waiting'), bl('b', 'plan', 'planned', 'waiting'), bl('c', 'rocket', 'delivered', 'done', { outcome: 'done' })];
    expect(lineCounts(L(units)).ideas).toBe(1);
    expect(lineChip(L(units))).toBeNull();
  });
});

describe('rocket CI (spec ci-status §5)', () => {
  const pr = (ci: NonNullable<LineUnit['prs']>[number]['ci'], over = {}) => ({ repo: 'a/b', number: 1, url: 'u', base: 'release/staging', ci,
    since: '2026-09-30T10:02:00Z', finishedAt: null, buildUrl: null, desc: null, ...over });
  const rocket = (prs: LineUnit['prs']) => U('rocket:idea:1', 'rocket', 'delivered', 'done', { outcome: 'merged', prs });
  it('pending: amber tag, running, live duration', () => {
    const n = byId(buildLineScene(L([rocket([pr('pending')])]), NOW))['unit:rocket:idea:1'];
    expect(n).toMatchObject({ tag: 'MRG ●', tone: 'ask', running: true, sublabel: 'CI (3m 0s)' });
  });
  it('success / no prs', () => {
    const ok = byId(buildLineScene(L([rocket([pr('success', { finishedAt: '2026-09-30T10:04:41Z' })])]), NOW))['unit:rocket:idea:1'];
    expect(ok).toMatchObject({ tag: 'MRG ✓', tone: 'done', running: false, sublabel: 'CI ✓ (2m 41s)' });
    const plain = byId(buildLineScene(L([rocket(undefined)]), NOW))['unit:rocket:idea:1'];
    expect(plain).toMatchObject({ tag: 'MRG', sublabel: 'merged' });
  });
});

describe('awaiting your approval (👋)', () => {
  const awaiting = { station: 'brainstorm' as const, unitId: 'idea:1', since: '2026-09-30T10:00:00Z', text: 'Bạn thấy thiết kế này ổn chưa?' };
  const main = { ref: 'main', role: 'Orchestration', description: 'Chờ bạn duyệt', station: 'brainstorm' as const, active: false };
  const l = L([U('idea:1', 'idea', 'brainstorm', 'waiting')], { workers: [main], awaiting });
  it('the machine at that station gets the 👋 badge (its own tone, not ❓), sublabel "awaiting approval"; the unit a 👋 marker', () => {
    const s = buildLineScene(l, NOW);
    const n = byId(s);
    expect(n['machine:ln-brainstorm']).toMatchObject({ tone: 'wait', sublabel: 'awaiting approval', wait: awaiting.text, badge: 0 });
    expect(n['machine:ln-plan'].wait).toBeUndefined();
    expect(n['unit:idea:1'].wait).toBe(awaiting.text);
    expect(n['agent:worker-main']).toMatchObject({ tone: 'wait', sublabel: 'Chờ bạn duyệt' });
    expect(s.animated).toBe(true); // the badge pulses
    // spec waits on the same machine; a final review on its own
    expect(byId(buildLineScene(L([U('rocket:p', 'rocket', 'final', 'waiting')], { awaiting: { ...awaiting, station: 'final', unitId: 'rocket:p' } }), NOW))['machine:ln-final'].tone).toBe('wait');
  });
  it('without awaiting nothing changes', () => {
    const n = byId(buildLineScene(L([U('idea:1', 'idea', 'brainstorm', 'waiting')]), NOW));
    expect(n['machine:ln-brainstorm']).toMatchObject({ tone: 'idle', sublabel: 'idle' });
    expect(n['machine:ln-brainstorm'].wait).toBeUndefined();
  });
  it('no unit (chat session, all done): the machine at the coordinator\'s station carries the 👋 alone', () => {
    const n = byId(buildLineScene(L([U('task:a', 'task', 'implement', 'done')], { workers: [{ ...main, station: 'implement' }], awaiting: { station: 'implement', since: awaiting.since, text: 'Chạy release không?' } }), NOW));
    expect(n['machine:ln-implement']).toMatchObject({ tone: 'wait', wait: 'Chạy release không?' });
    expect(Object.values(n).filter((x) => x.wait)).toHaveLength(1);
  });
  it('sidebar chip: "approve" (the row\'s waving 👋 is by the title)', () => {
    expect(lineChip(l)).toEqual({ text: 'approve', tone: 'wait' });
  });
});
