import { describe, it, expect } from 'vitest';
import type { LineUnit, SessionLineDTO } from '@af/shared';
import { buildWorkTree, type TreeNode } from '../src/line/work-tree.ts';

const U = (id: string, kind: LineUnit['kind'], station: LineUnit['station'], state: LineUnit['state'], over: Partial<LineUnit> = {}): LineUnit =>
  ({ id, kind, title: id, parentId: null, rootId: id, station, state, since: null, ...over });
const L = (units: LineUnit[]): SessionLineDTO =>
  ({ sessionId: 's1', mode: 'superpowers', units, workers: [], asks: [], recent: [], warning: null, updatedAt: '' });
const steps = (n: TreeNode) => n.steps.map((s) => `${s.station}:${s.status}`);

describe('buildWorkTree', () => {
  it('(a) backlog item → plan → 3 tasks: Brainstorm/Plan/Splitter done, Implement current, children listed under it with their own station', () => {
    const bl = 'bl:abc123';
    const tree = buildWorkTree(L([
      U(bl, 'task', 'implement', 'done', { title: 'TASK-107 search' }),
      U('plan:/r/p.md', 'plan', 'planned', 'waiting', { parentId: bl, rootId: bl, total: 3, doneCount: 1 }),
      U('task:/r/p.md#1', 'task', 'assemble', 'done', { parentId: 'plan:/r/p.md', rootId: bl, title: 'One' }),
      U('task:/r/p.md#2', 'task', 'implement', 'active', { parentId: 'plan:/r/p.md', rootId: bl, title: 'Two', lines: ['dispatched'] }),
      U('task:/r/p.md#3', 'task', 'queued', 'waiting', { parentId: 'plan:/r/p.md', rootId: bl, title: 'Three' }),
    ]));
    expect(tree.map((n) => n.unit.id)).toEqual([bl]);
    const [root] = tree;
    expect(steps(root)).toEqual([
      'brainstorm:done', 'plan:done', 'split:done', 'implement:current', 'review:todo', 'assemble:todo',
      'final:todo', 'finish:todo', 'delivered:todo',
    ]);
    expect(root.current).toBe('Implement');
    expect(root.children.map((c) => c.unit.id)).toEqual(['task:/r/p.md#1', 'task:/r/p.md#2', 'task:/r/p.md#3']);
    const [one, two, three] = root.children;
    expect(steps(one).every((s) => s.endsWith(':done'))).toBe(true);
    expect(one.current).toBe('done');
    expect(steps(two)).toEqual(['implement:current', 'review:todo', 'assemble:todo']);
    expect(two.current).toBe('Implement');
    expect(steps(three).every((s) => s.endsWith(':todo'))).toBe(true);
    expect(three.current).toBe('waiting');
  });

  it('(b) bounded idea: no Spec/Plan/Splitter', () => {
    const tree = buildWorkTree(L([
      U('idea:0', 'idea', 'brainstorm', 'waiting'),
      U('idea:1', 'idea', 'brainstorm', 'done', { title: 'Git chip' }),
      U('task:idea:1', 'task', 'implement', 'active', { parentId: 'idea:1', rootId: 'idea:1' }),
    ]));
    expect(tree.map((n) => n.unit.id)).toEqual(['idea:1']); // empty idea:0 is not a root
    expect(steps(tree[0])).toEqual(['brainstorm:done', 'implement:current', 'review:todo', 'delivered:todo']);
    expect(tree[0].children).toEqual([]);
  });

  it('(c) backlog item still only in Inbox: starts at its section, current there', () => {
    const tree = buildWorkTree(L([U('bl:inb001', 'idea', 'brainstorm', 'waiting', { copies: [] })]));
    expect(steps(tree[0])).toEqual(['brainstorm:current', 'implement:todo', 'review:todo', 'delivered:todo']);
    expect(tree[0].current).toBe('Brainstorm');
  });

  it('spec + plan + delivered rocket: every step done through Ready to launch', () => {
    const tree = buildWorkTree(L([
      U('idea:1', 'idea', 'brainstorm', 'done'),
      U('spec:s', 'spec', 'spec', 'done', { parentId: 'idea:1', rootId: 'idea:1' }),
      U('plan:p', 'plan', 'planned', 'done', { parentId: 'spec:s', rootId: 'idea:1', total: 1, doneCount: 1 }),
      U('task:p#1', 'task', 'assemble', 'done', { parentId: 'plan:p', rootId: 'idea:1' }),
      U('rocket:p', 'rocket', 'delivered', 'done', { parentId: 'plan:p', rootId: 'idea:1', outcome: 'released' }),
    ]));
    expect(tree[0].steps.map((s) => s.station)).toEqual(['brainstorm', 'spec', 'plan', 'split', 'implement', 'review', 'assemble', 'final', 'finish', 'delivered']);
    expect(tree[0].steps.every((s) => s.status === 'done')).toBe(true);
    expect(tree[0].current).toBe('Ready to launch');
  });

  it('Done backlog item consumed by a plan (kind idea at delivered) renders as a finished root', () => {
    const bl = 'bl:done01';
    const tree = buildWorkTree(L([
      U(bl, 'idea', 'delivered', 'done'),
      U('plan:p', 'plan', 'planned', 'done', { parentId: bl, rootId: bl, total: 1, doneCount: 1 }),
      U('task:p#1', 'task', 'assemble', 'done', { parentId: 'plan:p', rootId: bl }),
      U('rocket:p', 'rocket', 'delivered', 'done', { parentId: 'plan:p', rootId: bl, outcome: 'merged' }),
    ]));
    expect(tree).toHaveLength(1);
    expect(tree[0].steps.at(-1)).toMatchObject({ station: 'delivered', label: 'Ready to launch', status: 'done' });
    expect(tree[0].steps.every((s) => s.status === 'done')).toBe(true);
  });

  it('tracked todos list under Implement; a fix round adds a Fix step to that task', () => {
    const tree = buildWorkTree(L([
      U('idea:1', 'idea', 'brainstorm', 'done'),
      U('task:todo:1:0', 'task', 'fix', 'active', { parentId: 'idea:1', rootId: 'idea:1', tag: '#1', fixRounds: 1 }),
      U('task:todo:1:1', 'task', 'review', 'waiting', { parentId: 'idea:1', rootId: 'idea:1', tag: '#2' }),
    ]));
    expect(tree[0].steps.map((s) => s.station)).toEqual(['brainstorm', 'split', 'implement', 'review', 'delivered']);
    expect(tree[0].children.map((c) => c.unit.id)).toEqual(['task:todo:1:0', 'task:todo:1:1']);
    expect(steps(tree[0].children[0])).toEqual(['implement:done', 'review:done', 'fix:current']);
    expect(steps(tree[0].children[1])).toEqual(['implement:done', 'review:current']);
  });

  it('backlog items only in the file show the steps they passed ✔: Ready at Plan, Now at Implement, Done all ✔', () => {
    const tree = buildWorkTree(L([
      U('bl:rdy001', 'plan', 'planned', 'waiting'),
      U('bl:don001', 'rocket', 'delivered', 'done', { outcome: 'done' }),
      U('bl:now001', 'task', 'implement', 'active'),
    ]));
    expect(tree[0].steps.slice(0, 2).map((x) => `${x.station}:${x.status}`)).toEqual(['brainstorm:done', 'plan:current']);
    expect(tree[1].steps.length).toBeGreaterThan(1);
    expect(tree[1].steps.every((x) => x.status === 'done')).toBe(true);
    expect(steps(tree[2])).toEqual(['brainstorm:done', 'implement:current', 'review:todo', 'delivered:todo']);
  });
});

describe('buildWorkTree · fix round 1', () => {
  const plan = (root: string, tasks: [string, LineUnit['station'], LineUnit['state']][]) => [
    U('plan:p', 'plan', 'planned', 'waiting', { parentId: root, rootId: root, total: tasks.length }),
    ...tasks.map(([n, st, state]) => U(`task:p#${n}`, 'task', st, state, { parentId: 'plan:p', rootId: root })),
  ];
  const status = (n: TreeNode, k: string) => n.steps.find((s) => s.station === k)?.status;

  it('a consumed idea segment (idea done, no children) is not a root', () => {
    const tree = buildWorkTree(L([U('idea:2', 'idea', 'brainstorm', 'done'), U('bl:aaa111', 'task', 'implement', 'active')]));
    expect(tree.map((n) => n.unit.id)).toEqual(['bl:aaa111']);
  });

  it('task steps come from the children: A at review + B queued ⇒ Splitter done, B waits at Implement: Implement + Review current', () => {
    const [root] = buildWorkTree(L([U('idea:1', 'idea', 'brainstorm', 'done'), ...plan('idea:1', [['1', 'review', 'active'], ['2', 'queued', 'waiting']])]));
    expect(status(root, 'split')).toBe('done');
    expect(status(root, 'implement')).toBe('current');
    expect(status(root, 'review')).toBe('current');
    expect(status(root, 'assemble')).toBe('todo');
    expect(status(root, 'plan')).toBe('done');
  });

  it('A at review (fix loop) + B at implement ⇒ Implement and Review both current; all tasks done ⇒ Assembler done', () => {
    const [root] = buildWorkTree(L([U('idea:1', 'idea', 'brainstorm', 'done'), ...plan('idea:1', [['1', 'fix', 'active'], ['2', 'implement', 'active']])]));
    expect(status(root, 'implement')).toBe('current');
    expect(status(root, 'review')).toBe('current');
    const [done] = buildWorkTree(L([U('idea:1', 'idea', 'brainstorm', 'done'), ...plan('idea:1', [['1', 'assemble', 'done'], ['2', 'assemble', 'done']]),
      U('rocket:p', 'rocket', 'final', 'active', { parentId: 'plan:p', rootId: 'idea:1' })]));
    expect(done.steps.map((s) => `${s.station}:${s.status}`)).toEqual([
      'brainstorm:done', 'plan:done', 'split:done', 'implement:done', 'review:done', 'assemble:done', 'final:current', 'finish:todo', 'delivered:todo']);
  });

  it('consumed Done backlog item keeping its kind (rocket, done, with children) is one root ✔ through Ready to launch, rocket not a child', () => {
    const bl = 'bl:don002';
    const tree = buildWorkTree(L([
      U(bl, 'rocket', 'delivered', 'done', { outcome: 'done' }),
      ...plan(bl, [['1', 'assemble', 'done']]).map((u) => (u.kind === 'plan' ? { ...u, state: 'done' as const } : u)),
      U('rocket:p', 'rocket', 'delivered', 'done', { parentId: 'plan:p', rootId: bl, outcome: 'merged' }),
    ]));
    expect(tree.map((n) => n.unit.id)).toEqual([bl]);
    expect(tree[0].steps.at(-1)).toMatchObject({ station: 'delivered', status: 'done' });
    expect(tree[0].steps.every((s) => s.status === 'done')).toBe(true);
    expect(tree[0].children.map((c) => c.unit.id)).toEqual(['task:p#1']);
  });

  it('an open generic task in a branch keeps its step current even when the other tasks are done', () => {
    const bl = 'bl:now001';
    const tree = buildWorkTree(L([
      U(bl, 'task', 'implement', 'waiting'),
      U('task:todo:1', 'task', 'assemble', 'done', { parentId: bl, rootId: bl }),
      U('task:idea:1', 'task', 'implement', 'active', { parentId: bl, rootId: bl }),
    ]));
    expect(tree.map((n) => n.unit.id)).toEqual([bl]);
    expect(tree[0].steps.find((s) => s.station === 'implement')!.status).toBe('current');
    expect(tree[0].children.map((c) => c.unit.id)).toEqual(['task:todo:1']);
  });

  it('todos delivered with their idea\'s rocket: ✔ through Ready to launch, listed as children', () => {
    const tree = buildWorkTree(L([
      U('idea:0', 'idea', 'brainstorm', 'done', { title: 'Discussion' }),
      U('task:todo:0:0', 'task', 'assemble', 'done', { parentId: 'idea:0', rootId: 'idea:0' }),
      U('rocket:idea:0', 'rocket', 'delivered', 'done', { parentId: 'idea:0', rootId: 'idea:0', outcome: 'released' }),
    ]));
    expect(tree.map((n) => n.unit.id)).toEqual(['idea:0']);
    for (const n of tree) {
      expect(n.steps.every((s) => s.status === 'done')).toBe(true);
      expect(n.current).toBe('Ready to launch');
      expect(n.children.map((c) => c.current)).toEqual(['done']);
    }
  });

  it('an idea split into dispatched subagent tasks: the idea hands off, S1/S2 listed at implement', () => {
    const [n] = buildWorkTree(L([
      U('idea:2', 'idea', 'brainstorm', 'done', { title: 'Split the parser' }),
      U('task:sub:a', 'task', 'implement', 'active', { parentId: 'idea:2', rootId: 'idea:2', tag: 'S1' }),
      U('task:sub:b', 'task', 'implement', 'waiting', { parentId: 'idea:2', rootId: 'idea:2', tag: 'S2' }),
    ]));
    expect(n.current).toBe('Implement');
    expect(steps(n)).toEqual(['brainstorm:done', 'split:done', 'implement:current', 'review:todo', 'delivered:todo']);
    expect(n.children.map((c) => `${c.unit.tag}:${c.current}`)).toEqual(['S1:Implement', 'S2:Implement']);
  });
});

describe('buildWorkTree: awaiting (👋)', () => {
  it('the waiting unit\'s step is marked 👋 and the row says "awaiting approval"', () => {
    const l = { ...L([U('idea:1', 'idea', 'brainstorm', 'waiting')]), awaiting: { station: 'brainstorm' as const, unitId: 'idea:1', since: '', text: 'ổn chưa?' } };
    const [root] = buildWorkTree(l);
    expect(root.current).toBe('👋 awaiting approval');
    expect(root.wait).toBe('ổn chưa?');
    expect(root.steps[0]).toMatchObject({ station: 'brainstorm', status: 'current', wait: true });
    expect(root.steps.filter((s) => s.wait)).toHaveLength(1);
    const [plain] = buildWorkTree(L([U('idea:1', 'idea', 'brainstorm', 'waiting')]));
    expect(plain.current).toBe('Brainstorm');
    expect(plain.steps.some((s) => s.wait)).toBe(false);
    const [none] = buildWorkTree({ ...L([U('idea:1', 'idea', 'brainstorm', 'waiting')]), awaiting: { station: 'brainstorm' as const, since: '', text: 'ổn chưa?' } });
    expect(none.wait).toBeUndefined();     // no unit: the tree has no row to mark
  });
});
