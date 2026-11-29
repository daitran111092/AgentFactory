import { describe, it, expect } from 'vitest';
import type { LineUnit, SessionLineDTO } from '@af/shared';
import { MAX_STAGES, deriveStages } from '../src/three/stage-script.ts';

const U = (id: string, kind: LineUnit['kind'], station: LineUnit['station'], state: LineUnit['state'], over: Partial<LineUnit> = {}): LineUnit =>
  ({ id, kind, title: `${kind} ${id}`, parentId: null, rootId: 'idea:1', station, state, since: null, ...over });
const L = (units: LineUnit[], over: Partial<SessionLineDTO> = {}): SessionLineDTO =>
  ({ sessionId: 's1', mode: 'superpowers', units, workers: [], asks: [], recent: [], warning: null, updatedAt: '2026-10-04T00:00:00Z', ...over });
const idea = (state: LineUnit['state'] = 'done') => U('idea:1', 'idea', 'brainstorm', state, { since: '2026-10-04T00:00:00Z' });
const spec = (over: Partial<LineUnit> = {}) => U('spec:a', 'spec', 'spec', 'done', { parentId: 'idea:1', ...over });
const plan = (over: Partial<LineUnit> = {}) => U('plan:p', 'plan', 'planned', 'done', { parentId: 'spec:a', total: 3, doneCount: 0, ...over });
const task = (n: number, station: LineUnit['station'], state: LineUnit['state'], over: Partial<LineUnit> = {}) =>
  U(`task:p#${n}`, 'task', station, state, { parentId: 'plan:p', title: `T${n}`, ...over });
const one = (l: SessionLineDTO) => deriveStages(l).stages[0];

describe('deriveStages', () => {
  it('chat sessions: cloud only', () => {
    expect(deriveStages(L([idea('active')], { mode: 'chat' }))).toMatchObject({ kind: 'cloud', stages: [] });
  });
  it('brainstorm → hologram → planning', () => {
    expect(one(L([idea('active')]))).toMatchObject({ phase: 'brainstorm', since: '2026-10-04T00:00:00Z', running: true });
    expect(one(L([idea(), spec({ state: 'waiting' })])).phase).toBe('hologram');
    expect(one(L([idea(), spec({ station: 'plan', state: 'active' })])).phase).toBe('planning');
    expect(one(L([idea(), spec(), plan({ station: 'plan', state: 'active', total: undefined })])).phase).toBe('planning');
    expect(one(L([idea(), spec(), plan({ total: undefined, state: 'waiting' })])).phase).toBe('hologram');
  });
  it('build: N tasks with stations, done = assemble/done', () => {
    const s = one(L([idea(), spec(), plan(), task(1, 'assemble', 'done', { fixRounds: 1 }), task(2, 'review', 'active'), task(3, 'queued', 'waiting')]));
    expect(s).toMatchObject({ phase: 'build', n: 3, bounded: false });
    expect(s.tasks.map((t) => [t.i, t.station, t.active, t.fixRounds])).toEqual([[1, 'done', false, 1], [2, 'review', true, 0], [3, 'queued', false, 0]]);
  });
  it('all tasks done → assembled; rocket stations → final / finish / ready', () => {
    const done = [idea(), spec(), plan({ doneCount: 3 }), task(1, 'assemble', 'done'), task(2, 'assemble', 'done'), task(3, 'assemble', 'done')];
    expect(one(L(done)).phase).toBe('assembled');
    const rocket = (station: LineUnit['station'], over: Partial<LineUnit> = {}) => U('rocket:p', 'rocket', station, station === 'delivered' ? 'done' : 'active', { parentId: 'plan:p', ...over });
    expect(one(L([...done, rocket('final')]))).toMatchObject({ phase: 'final', n: 3, finalFix: false });
    expect(one(L([...done, rocket('final')], { workers: [{ ref: 'sub:x', role: 'Fixer', description: 'Fix final review findings', station: 'final', active: true }] })).finalFix).toBe(true);
    expect(one(L([...done, rocket('finish')])).phase).toBe('finish');
    expect(one(L([...done, rocket('delivered', { outcome: 'pr' })]))).toMatchObject({ phase: 'ready', outcome: 'pr' });
  });
  it('bounded task (no plan): build with one task', () => {
    const s = one(L([idea(), U('task:idea:1', 'task', 'implement', 'active', { parentId: 'idea:1' })]));
    expect(s).toMatchObject({ phase: 'build', n: 1, bounded: true });
    expect(s.tasks[0]).toMatchObject({ i: 1, station: 'implement', active: true });
  });
  it('reported tasks without a plan (under the idea or the spec): build with those tasks', () => {
    const t = (id: string, parentId: string, station: LineUnit['station'], state: LineUnit['state']) => U(id, 'task', station, state, { parentId });
    const s = one(L([idea(), t('task:W1:T1', 'idea:1', 'implement', 'active'), t('task:W1:T2', 'idea:1', 'queued', 'waiting')]));
    expect(s).toMatchObject({ phase: 'build', n: 2, bounded: false });
    expect(s.tasks.map((x) => [x.i, x.station, x.active])).toEqual([[1, 'implement', true], [2, 'queued', false]]);
    expect(one(L([idea(), spec(), t('task:W1:build', 'spec:a', 'implement', 'active')]))).toMatchObject({ phase: 'build', n: 1 });
  });
  it('👋 lands on the stage holding the awaited unit; ❓ on the stage with an open unit at that station', () => {
    const l = L([idea(), spec({ state: 'waiting' }), U('idea:2', 'idea', 'brainstorm', 'waiting', { rootId: 'idea:2' })],
      { awaiting: { station: 'spec', unitId: 'spec:a', since: '2026-10-04T00:00:00Z', text: 'ổn chưa?' }, asks: [{ station: 'brainstorm', count: 1 }] });
    const st = deriveStages(l).stages;
    expect(st.find((s) => s.rootId === 'idea:1')).toMatchObject({ wait: 'ổn chưa?', ask: false });
    expect(st.find((s) => s.rootId === 'idea:2')).toMatchObject({ wait: null, ask: true });
    expect(deriveStages(l).engineer.wait).toBe(true);
  });
  it('more than 8 ideas: the 8 newest, hidden = the rest', () => {
    const many = Array.from({ length: 11 }, (_, k) => U(`idea:${k + 1}`, 'idea', 'brainstorm', 'waiting', { rootId: `idea:${k + 1}` }));
    const r = deriveStages(L(many));
    expect(r.stages).toHaveLength(MAX_STAGES); expect(r.hidden).toBe(3);
    expect(r.stages.at(-1)!.rootId).toBe('idea:11'); expect(r.stages[0].rootId).toBe('idea:4');
  });
  it('backlog roots and tracked todos are not stages', () => {
    const r = deriveStages(L([idea('active'), U('bl:x', 'idea', 'brainstorm', 'waiting', { rootId: 'bl:x' }), U('task:todo:1', 'task', 'implement', 'waiting', { rootId: 'task:todo:1' })]));
    expect(r.stages.map((s) => s.rootId)).toEqual(['idea:1']);
  });
});
