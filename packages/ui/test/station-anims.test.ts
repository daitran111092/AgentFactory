import { describe, it, expect } from 'vitest';
import type { LineUnit, SessionLineDTO } from '@af/shared';
import { LX, beltRoute, buildLineScene, lineChip, lineExit } from '../src/line/line-scene.ts';
import { STATION_GLYPHS } from '../src/line/station-glyphs.ts';
import { diffTweens, tweened } from '../src/line/tween.ts';
import type { Scene, SceneNode } from '../src/line/types.ts';

const U = (id: string, kind: LineUnit['kind'], station: LineUnit['station'], state: LineUnit['state'], over: Partial<LineUnit> = {}): LineUnit =>
  ({ id, kind, title: `${kind} ${id}`, parentId: null, rootId: 'idea:1', station, state, since: null, ...over });
const L = (units: LineUnit[], over: Partial<SessionLineDTO> = {}): SessionLineDTO =>
  ({ sessionId: 's1', mode: 'superpowers', units, workers: [], asks: [], recent: [], warning: null, updatedAt: '2026-09-30T10:00:00Z', ...over });
const NOW = Date.parse('2026-09-30T10:05:00Z');
const byId = (s: Scene) => Object.fromEntries(s.nodes.map((n) => [n.id, n]));
const main = (active: boolean) => ({ ref: 'main', role: 'Orchestration', description: active ? 'Đang xử lý' : 'Rảnh', station: 'implement' as const, active });

describe('station glyphs', () => {
  it('every line machine has its own glyph', () => {
    const s = buildLineScene(L([]), NOW);
    for (const m of s.nodes.filter((n) => n.kind === 'machine')) expect(STATION_GLYPHS[m.key.slice(3)], m.key).toBeTypeOf('function');
  });
});

describe('labels', () => {
  it('coordinator reads ORCHESTRATION, dock READY TO LAUNCH, ship band Launch', () => {
    const s = buildLineScene(L([], { workers: [main(false)] }), NOW);
    expect(byId(s)['agent:worker-main'].label).toBe('ORCHESTRATION');
    expect(byId(s)['dock:line-dock'].label).toBe('🚀 READY TO LAUNCH');
    expect(s.bands.find((b) => b.phase === 'ln-ship')?.label).toBe('🚀 Launch');
  });
});

describe('splitter', () => {
  const queued = [U('task:p#2', 'task', 'queued', 'waiting'), U('task:p#3', 'task', 'queued', 'waiting')];
  it('a queue waiting behind it is not work: idle, it just counts the queue', () => {
    const s = buildLineScene(L([U('task:p#1', 'task', 'implement', 'active'), ...queued]), NOW);
    expect(byId(s)['machine:ln-cut']).toMatchObject({ running: false, tone: 'idle', sublabel: '2 task queued' });
    expect(byId(buildLineScene(L([U('task:p#1', 'task', 'implement', 'active')]), NOW))['machine:ln-cut']).toMatchObject({ running: false, sublabel: 'rảnh' });
  });
});

describe('assembler progress', () => {
  it('carries done/total of the plan being assembled; none ⇒ undefined', () => {
    const plan = U('plan:p', 'plan', 'planned', 'done', { total: 4, doneCount: 1 });
    expect(byId(buildLineScene(L([plan]), NOW))['machine:ln-assemble'].progress).toBe(0.25);
    expect(byId(buildLineScene(L([]), NOW))['machine:ln-assemble'].progress).toBeUndefined();
  });
});

describe('rockets', () => {
  it('rocket units draw as rockets; delivered ones are docked', () => {
    const s = buildLineScene(L([U('rocket:a', 'rocket', 'final', 'active'), U('rocket:b', 'rocket', 'delivered', 'done')]), NOW);
    expect(byId(s)['unit:rocket:a']).toMatchObject({ shape: 'rocket' });
    expect(byId(s)['unit:rocket:a'].docked).toBeFalsy();
    expect(byId(s)['unit:rocket:b']).toMatchObject({ shape: 'rocket', docked: true });
  });
});

describe('baton', () => {
  it('points from Orchestration to the machine at work', () => {
    const s = buildLineScene(L([U('task:p#1', 'task', 'review', 'active')], { workers: [main(true)] }), NOW);
    const m = byId(s)['agent:worker-main'];
    expect(s.batons).toEqual([{ from: [m.x, m.y + m.h / 2], to: [LX.review, -110 - 30], tone: 'run' }]);
  });
  it('a running coordinator with no machine at work hands nothing out: no baton (nor to its anchor station)', () => {
    expect(buildLineScene(L([], { workers: [main(true)] }), NOW).batons).toEqual([]);
    // Everything delivered, the session answers a follow-up: the anchor is the dock, but Finish is not working.
    const done = buildLineScene(L([U('rocket:a', 'rocket', 'delivered', 'done')], { workers: [{ ...main(true), station: 'delivered' as const }] }), NOW);
    expect(done.batons).toEqual([]);
  });
  it('waiting for your approval: violet, to the 👋 machine', () => {
    const s = buildLineScene(L([U('idea:1', 'idea', 'brainstorm', 'waiting')],
      { workers: [main(false)], awaiting: { station: 'brainstorm', unitId: 'idea:1', since: '2026-09-30T10:00:00Z', text: 'ổn chưa?' } }), NOW);
    expect(s.batons).toEqual([expect.objectContaining({ to: [LX.brainstorm, -140], tone: 'wait' })]);
  });
  it('none when nothing runs, or without a coordinator', () => {
    expect(buildLineScene(L([], { workers: [main(false)] }), NOW).batons).toEqual([]);
    expect(buildLineScene(L([U('idea:1', 'idea', 'brainstorm', 'active')]), NOW).batons).toEqual([]);
  });
});

describe('beltRoute', () => {
  it('main belt: drop onto the belt, ride it, climb up', () => {
    expect(beltRoute([0, -110], [520, -110])).toEqual([[0, -110], [0, 0], [520, 0], [520, -110]]);
  });
  it('into and out of the fixer loop go via the loop belt', () => {
    const fy = LX.fixY;
    expect(beltRoute([LX.review, -110], [LX.fixX, fy - 110])).toEqual([[LX.review, -110], [LX.review, 0], [LX.review, fy], [LX.fixX, fy], [LX.fixX, fy - 110]]);
    expect(beltRoute([LX.fixX, fy - 110], [LX.impl, -110])).toEqual([[LX.fixX, fy - 110], [LX.fixX, fy], [LX.impl, fy], [LX.impl, 0], [LX.impl, -110]]);
  });
});

const unitNode = (id: string, x: number, y: number, shape: SceneNode['shape'] = 'diamond'): SceneNode => ({
  id: `unit:${id}`, kind: 'unit', key: id, x, y, w: 34, h: 34, label: id, sublabel: '', tone: 'run', phase: null, shape, badge: 0, ask: null,
  target: null, select: null, parentId: null, running: true, strip: null, icon: null,
});
const scene = (nodes: SceneNode[]): Scene => ({ tier: 4, focus: {}, nodes, belts: [], bands: [], bounds: { x: 0, y: 0, w: 1, h: 1 }, empty: null, assign: null, animated: false });
const straight = (a: [number, number], b: [number, number]): [number, number][] => [a, b];

describe('unit tweens', () => {
  it('a unit that changed station rides from its old spot to the new one', () => {
    const tw = diffTweens(scene([unitNode('t1', 0, 0)]), scene([unitNode('t1', 700, 0)]), 10, straight);
    expect(tw).toHaveLength(1);
    expect(tw[0]).toMatchObject({ id: 'unit:t1', t0: 10, pop: false });
    const next = scene([unitNode('t1', 700, 0)]);
    const start = tweened(next, tw, 10), mid = tweened(next, tw, 10 + tw[0].dur / 2), end = tweened(next, tw, 10 + tw[0].dur + 0.01);
    expect(start.scene.nodes[0]).toMatchObject({ x: 0, moving: true });
    expect(mid.scene.nodes[0].x).toBeCloseTo(350, 0);
    expect(end.scene.nodes[0]).toMatchObject({ x: 700 });
    expect(end.scene.nodes[0].moving).toBeFalsy();
    expect(end.live).toEqual([]);
  });
  it('a shape change pops; a new unit pops in place; unmoved units get no tween', () => {
    const tw = diffTweens(scene([unitNode('a', 0, 0, 'circle'), unitNode('b', 5, 5)]),
      scene([unitNode('a', 300, 0, 'square'), unitNode('b', 5, 5), unitNode('c', 9, 9)]), 0, straight);
    expect(tw.map((t) => [t.id, t.pop])).toEqual([['unit:a', true], ['unit:c', true]]);
    const c = tweened(scene([unitNode('c', 9, 9)]), tw, 0.15).scene.nodes[0];
    expect(c.x).toBe(9);
    expect(c.w).toBeGreaterThan(34);
  });
  it('first scene: nothing to tween', () => {
    expect(diffTweens(null, scene([unitNode('a', 0, 0)]), 0, straight)).toEqual([]);
  });
});

describe('baton priority', () => {
  it('a queue behind the splitter never draws the baton: it goes to the machine working a unit', () => {
    const s = buildLineScene(L([U('task:p#1', 'task', 'implement', 'active'), U('task:p#2', 'task', 'queued', 'waiting')], { workers: [main(true)] }), NOW);
    expect(s.batons?.[0].to).toEqual([LX.impl, -140]);
  });
});

describe('exit rides', () => {
  it('a unit gone from the scene rides to its exit spot as a ghost, then is gone', () => {
    const tw = diffTweens(scene([unitNode('t1', 0, 0)]), scene([]), 0, straight, (n) => (n.key === 't1' ? [500, 0] : null));
    expect(tw).toHaveLength(1);
    const mid = tweened(scene([]), tw, tw[0].dur / 2);
    expect(mid.scene.nodes).toHaveLength(1);
    expect(mid.scene.nodes[0]).toMatchObject({ id: 'unit:t1', moving: true });
    expect(mid.scene.nodes[0].x).toBeCloseTo(250, 0);
    expect(tweened(scene([]), tw, tw[0].dur + 0.01).scene.nodes).toEqual([]);
  });
  it('no exit spot ⇒ it just disappears', () => {
    expect(diffTweens(scene([unitNode('t1', 0, 0)]), scene([]), 0, straight, () => null)).toEqual([]);
  });
  it('line exits: tasks go into the assembler, others vanish', () => {
    const s = buildLineScene(L([U('task:p#1', 'task', 'review', 'active')]), NOW);
    const n = byId(s)['unit:task:p#1'];
    expect(lineExit(n)).toEqual([LX.assemble, -110]);
    expect(lineExit({ ...n, key: 'idea:1', shape: 'circle' })).toBeNull();
  });
});

describe('spec being planned', () => {
  it('sits active at the Plan machine, which runs and gets the baton; the chip reads Plan', () => {
    const l = L([U('spec:a', 'spec', 'plan', 'active')], { workers: [{ ...main(true), station: 'plan' as const }] });
    const s = buildLineScene(l, NOW);
    expect(byId(s)['unit:spec:a']).toMatchObject({ x: LX.plan, shape: 'square' });
    expect(byId(s)['machine:ln-plan']).toMatchObject({ running: true, tone: 'run' });
    expect(s.batons?.[0].to).toEqual([LX.plan, -140]);
    expect(lineChip(l)?.text).toBe('📋 Plan');
  });
});
