import { describe, it, expect } from 'vitest';
import type { StageState, TaskView } from '../src/three/stage-script.ts';
import { StageQueue, restingScene, sceneDuration, scenesBetween } from '../src/three/stage-queue.ts';

const T = (i: number, station: TaskView['station'], active = false, fixRounds = 0): TaskView => ({ i, unitId: `task:p#${i}`, title: `T${i}`, station, active, fixRounds });
const S = (over: Partial<StageState>): StageState => ({ rootId: 'idea:1', title: 'x', phase: 'brainstorm', since: null, n: 0, tasks: [], bounded: false, finalFix: false, wait: null, ask: false, running: false, ...over });
const ks = (sc: { k: string; task?: number; layer?: string }[]) => sc.map((s) => [s.k, s.task, s.layer].filter((x) => x !== undefined).join(':'));

describe('scenesBetween', () => {
  it('brainstorm → hologram → planning → split', () => {
    expect(ks(scenesBetween(S({}), S({ phase: 'hologram' })))).toEqual(['project']);
    expect(ks(scenesBetween(S({}), S({ phase: 'planning' })))).toEqual(['project']);
    expect(ks(scenesBetween(S({ phase: 'planning' }), S({ phase: 'build', n: 2, tasks: [T(1, 'queued'), T(2, 'queued')] })))).toEqual(['split']);
  });
  it('one task step at a time', () => {
    const b = (t: TaskView) => S({ phase: 'build', n: 1, tasks: [t] });
    expect(ks(scenesBetween(b(T(1, 'queued')), b(T(1, 'implement', true))))).toEqual(['weld:1:clay', 'weld:1:rough', 'weld:1:final']);
    expect(ks(scenesBetween(b(T(1, 'implement', true)), b(T(1, 'review', true))))).toEqual(['review:1']);
    expect(ks(scenesBetween(b(T(1, 'review', true)), b(T(1, 'fix', true, 1))))).toEqual(['fix:1']);
    expect(ks(scenesBetween(b(T(1, 'fix', true, 1)), b(T(1, 'review', true, 1))))).toEqual(['review:1']);
    expect(ks(scenesBetween(b(T(1, 'review', true)), b(T(1, 'done'))))).toEqual(['taskDone:1']);
  });
  it('skipped steps are all played: queued → done', () => {
    const b = (t: TaskView) => S({ phase: 'build', n: 1, tasks: [t] });
    expect(ks(scenesBetween(b(T(1, 'queued')), b(T(1, 'done'))))).toEqual(['weld:1:clay', 'weld:1:rough', 'weld:1:final', 'review:1', 'taskDone:1']);
    expect(ks(scenesBetween(b(T(1, 'review', true)), b(T(1, 'review', true, 1))))).toEqual(['fix:1', 'review:1']);   // a fix round slipped by
  });
  it('several tasks advance in one update: in task order', () => {
    const a = S({ phase: 'build', n: 2, tasks: [T(1, 'queued'), T(2, 'queued')] });
    const b = S({ phase: 'build', n: 2, tasks: [T(1, 'done'), T(2, 'implement', true)] });
    expect(ks(scenesBetween(a, b))).toEqual(['weld:1:clay', 'weld:1:rough', 'weld:1:final', 'review:1', 'taskDone:1', 'weld:2:clay', 'weld:2:rough', 'weld:2:final']);
  });
  it('build → assembled finishes the open tasks first; then final / finish / ready', () => {
    const a = S({ phase: 'build', n: 2, tasks: [T(1, 'done'), T(2, 'review', true)] });
    const b = S({ phase: 'assembled', n: 2, tasks: [T(1, 'done'), T(2, 'done')] });
    expect(ks(scenesBetween(a, b))).toEqual(['taskDone:2', 'assemble']);
    expect(ks(scenesBetween(b, { ...b, phase: 'ready' }))).toEqual(['finalReview', 'finish', 'ready']);
    expect(ks(scenesBetween({ ...b, phase: 'final' }, { ...b, phase: 'final', finalFix: true }))).toEqual(['finalReview']);
  });
  it('n changes after the split: re-split, done tasks stay done', () => {
    const a = S({ phase: 'build', n: 2, tasks: [T(1, 'done'), T(2, 'queued')] });
    const b = S({ phase: 'build', n: 3, tasks: [T(1, 'done'), T(2, 'queued'), T(3, 'queued')] });
    expect(ks(scenesBetween(a, b))).toEqual(['split']);
  });
  it('bounded jobs skip the split', () => {
    expect(ks(scenesBetween(S({ phase: 'brainstorm' }), S({ phase: 'build', n: 1, bounded: true, tasks: [T(1, 'implement', true)] })))).toEqual(['project', 'weld:1:clay', 'weld:1:rough', 'weld:1:final']);
  });
  it('going backwards (root reset): jump to the resting scene', () => {
    expect(ks(scenesBetween(S({ phase: 'ready' }), S({ phase: 'brainstorm' })))).toEqual(['cloud']);
  });
});

describe('restingScene / durations', () => {
  it('resting scenes loop (duration 0); timed scenes follow the spec', () => {
    expect(restingScene(S({}))).toMatchObject({ k: 'cloud' });
    expect(restingScene(S({ phase: 'build', n: 1, tasks: [T(1, 'implement', true)] }))).toEqual({ k: 'polish', task: 1 });
    expect(restingScene(S({ phase: 'build', n: 1, tasks: [T(1, 'review', true)] }))).toEqual({ k: 'review', task: 1 });
    expect(restingScene(S({ phase: 'build', n: 1, tasks: [T(1, 'queued')] }))).toEqual({ k: 'grid' });
    expect(sceneDuration({ k: 'project' })).toBe(6);
    expect(sceneDuration({ k: 'weld', task: 1, layer: 'clay' })).toBe(3);
    expect(sceneDuration({ k: 'assemble', n: 30 })).toBe(10);
    expect(sceneDuration({ k: 'assemble', n: 5 })).toBe(3);
    expect(sceneDuration({ k: 'polish', task: 1 })).toBe(0);
  });
});

describe('StageQueue', () => {
  const b0 = S({ phase: 'build', n: 1, tasks: [T(1, 'queued')] });
  it('opens on the current state (no history)', () => {
    const q = new StageQueue(S({ phase: 'build', n: 1, tasks: [T(1, 'review', true)] }));
    expect(q.playing()).toMatchObject({ scene: { k: 'review', task: 1 }, resting: true });
    expect(q.lag()).toBe(0);
  });
  it('plays every queued scene in order, then rests', () => {
    const q = new StageQueue(b0);
    q.push(S({ phase: 'build', n: 1, tasks: [T(1, 'done')] }));
    expect(q.lag()).toBeCloseTo(3 * 3 + 3.5 + 1.5);
    expect(q.playing().scene).toEqual({ k: 'weld', task: 1, layer: 'clay' });
    q.tick(3.1); expect(q.playing().scene).toEqual({ k: 'weld', task: 1, layer: 'rough' });
    q.tick(1.5); expect(q.playing().k).toBeCloseTo(1.6 / 3, 1);
    q.tick(20); expect(q.playing()).toMatchObject({ scene: { k: 'grid' }, resting: true });
  });
  it('catchUp drops the queue', () => {
    const q = new StageQueue(b0); q.push(S({ phase: 'build', n: 1, tasks: [T(1, 'done')] }));
    q.catchUp(); expect(q.lag()).toBe(0); expect(q.playing().resting).toBe(true);
  });
  it('still (reduced motion): never queues', () => {
    const q = new StageQueue(b0, { still: true }); q.push(S({ phase: 'build', n: 1, tasks: [T(1, 'done')] }));
    expect(q.lag()).toBe(0); expect(q.playing().scene).toEqual({ k: 'grid' });
  });
  it('a no-op push does not restart the resting loop', () => {
    const st = S({ phase: 'build', n: 1, tasks: [T(1, 'implement', true)] });
    const q = new StageQueue(st); q.tick(1.5); q.push({ ...st, running: true });
    expect(q.playing().t).toBe(1.5);
  });
  it('a backwards push clears pending scenes', () => {
    const q = new StageQueue(b0); q.push(S({ phase: 'build', n: 1, tasks: [T(1, 'done')] }));
    q.push(S({ phase: 'brainstorm' }));
    expect(q.lag()).toBe(0); expect(q.playing().scene.k).toBe('cloud');
  });
});

describe('StageQueue.shown: the overlay follows what has played (final review #5)', () => {
  const b0 = S({ phase: 'build', n: 2, tasks: [T(1, 'queued'), T(2, 'queued')] });
  const st = (q: StageQueue, i: number) => q.shown.tasks.find((t) => t.i === i)!.station;
  it('queued → done: task 1 is in progress until its taskDone scene has played', () => {
    const q = new StageQueue(b0);
    q.push(S({ phase: 'build', n: 2, tasks: [T(1, 'done'), T(2, 'queued')] }));
    expect(st(q, 1)).toBe('implement'); expect(st(q, 2)).toBe('queued');
    q.tick(9.1); expect(st(q, 1)).toBe('review');                     // welds played, review playing
    q.tick(3.5); expect(q.playing().scene.k).toBe('taskDone'); expect(st(q, 1)).not.toBe('done');
    q.tick(1.5); expect(st(q, 1)).toBe('done'); expect(q.shown).toBe(q.state);
  });
  it('a jump past build shows the phase being played, then the present', () => {
    const q = new StageQueue(S({ phase: 'planning' }));
    q.push(S({ phase: 'ready', n: 2, tasks: [T(1, 'done'), T(2, 'done')] }));
    expect(q.shown.phase).toBe('build');                              // split playing
    q.tick(3.1); expect(q.shown.phase).toBe('build'); expect(st(q, 1)).toBe('implement');
    q.catchUp(); expect(q.shown.phase).toBe('ready');
  });
  it('👋 / running are the present even while replaying', () => {
    const q = new StageQueue(b0);
    q.push(S({ phase: 'build', n: 2, tasks: [T(1, 'done'), T(2, 'queued')], wait: 'ổn chưa?', running: true }));
    expect(q.shown.wait).toBe('ổn chưa?'); expect(q.shown.running).toBe(true);
  });
  it('resting / still: shown is the present', () => {
    const q = new StageQueue(b0, { still: true });
    const next = S({ phase: 'build', n: 2, tasks: [T(1, 'done'), T(2, 'queued')] });
    q.push(next); expect(q.shown).toBe(next);
  });
});
