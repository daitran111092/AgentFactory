// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render, screen, fireEvent } from '@testing-library/react';
import type { LineUnit, SessionLineDTO } from '@af/shared';
import Workflow3D, { statusOf } from '../src/components/Workflow3D.tsx';
import type { StageState, TaskView } from '../src/three/stage-script.ts';
import { loadSkin, saveSkin } from '../src/three/skin.ts';

const U = (id: string, kind: LineUnit['kind'], station: LineUnit['station'], state: LineUnit['state'], over: Partial<LineUnit> = {}): LineUnit =>
  ({ id, kind, title: `${kind} ${id}`, parentId: null, rootId: 'idea:1', station, state, since: null, ...over });
const line = (units: LineUnit[], over: Partial<SessionLineDTO> = {}): SessionLineDTO =>
  ({ sessionId: 's1', mode: 'superpowers', units, workers: [], asks: [], recent: [], warning: null, updatedAt: '', ...over });
const build = (st2: LineUnit['station'], state2: LineUnit['state']) => line([
  U('idea:1', 'idea', 'brainstorm', 'done'), U('plan:p', 'plan', 'planned', 'done', { parentId: 'idea:1', total: 2 }),
  U('task:p#1', 'task', 'assemble', 'done', { parentId: 'plan:p', title: 'One' }), U('task:p#2', 'task', st2, state2, { parentId: 'plan:p', title: 'Two' }),
]);
const fakeWorld = () => { const w = { setStages: vi.fn(), setEngineer: vi.fn(), setMoving: vi.fn(), dispose: vi.fn() }; return { w, create: vi.fn(async () => w) }; };

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('skin choice', () => {
  it('defaults to 2d, persists one value for every session', () => {
    expect(loadSkin()).toBe('2d'); saveSkin('3d'); expect(loadSkin()).toBe('3d');
    localStorage.setItem('af.workflow.skin', 'bogus'); expect(loadSkin()).toBe('2d');
  });
});

describe('Workflow3D overlay', () => {
  it('passes the hero to the world (rocket by default)', async () => {
    const { create } = fakeWorld();
    await act(async () => { render(<Workflow3D line={build('review', 'active')} onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
    cleanup();
    await act(async () => { render(<Workflow3D line={build('review', 'active')} hero="gundam" onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
    expect(create.mock.calls.map((c) => (c as unknown as [unknown, { hero?: string }])[1].hero)).toEqual(['rocket', 'gundam']);
  });
  it('finish status follows the hero: the rocket goes to the launch pad, the Gundam lifts off (final review #6)', async () => {
    const { create } = fakeWorld();
    const fin = line([U('idea:1', 'idea', 'brainstorm', 'done'), U('plan:p', 'plan', 'planned', 'done', { parentId: 'idea:1', total: 1 }),
      U('task:p#1', 'task', 'assemble', 'done', { parentId: 'plan:p', title: 'One' }), U('rocket:1', 'rocket', 'finish', 'active', { parentId: 'plan:p', total: 1 })]);
    await act(async () => { render(<Workflow3D line={fin} onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
    expect(screen.getByTestId('w3d-status').textContent).toContain('Finish · to the launch pad');
    cleanup();
    await act(async () => { render(<Workflow3D line={fin} hero="gundam" onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
    expect(screen.getByTestId('w3d-status').textContent).toContain('Finish · take off');
  });
  it('panel frames: one per task, current framed, done coloured; hidden before split; status label', async () => {
    const { create } = fakeWorld();
    await act(async () => { render(<Workflow3D line={build('review', 'active')} onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
    expect(screen.getAllByTestId('w3d-cell').map((c) => c.getAttribute('data-state'))).toEqual(['done', 'current']);
    expect(screen.getByTestId('w3d-status').textContent).toContain('Task 2/2 · Review');
    cleanup();
    await act(async () => { render(<Workflow3D line={line([U('idea:1', 'idea', 'brainstorm', 'active')])} onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
    expect(screen.queryAllByTestId('w3d-cell')).toHaveLength(0);
  });
  it('chips only with ≥ 2 ideas; a chip pins, Auto unpins', async () => {
    const { create } = fakeWorld();
    const two = line([U('idea:1', 'idea', 'brainstorm', 'active'), U('idea:2', 'idea', 'brainstorm', 'waiting', { rootId: 'idea:2' })]);
    let r!: ReturnType<typeof render>;
    await act(async () => { r = render(<Workflow3D line={line([U('idea:1', 'idea', 'brainstorm', 'active')])} onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
    expect(screen.queryAllByTestId('w3d-chip')).toHaveLength(0);
    await act(async () => { r.rerender(<Workflow3D line={two} onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
    const chips = screen.getAllByTestId('w3d-chip'); expect(chips).toHaveLength(2);
    fireEvent.click(chips[1]); expect(chips[1].getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('w3d-chip-auto')); expect(screen.getByTestId('w3d-chip-auto').getAttribute('aria-pressed')).toBe('true');
  });
  it('a pinned idea that goes away falls back to Auto on the next frame', async () => {
    const cbs: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cbs.push(cb); return cbs.length; });
    let now = 1000; const perf = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const { create } = fakeWorld(); const onFocus = vi.fn();
    const ideas = (n: number) => line(Array.from({ length: n }, (_, i) => U(`idea:${i + 1}`, 'idea', 'brainstorm', 'active', { rootId: `idea:${i + 1}` })));
    const el = (n: number) => <Workflow3D line={ideas(n)} onOpenChat={() => {}} onFallback={() => {}} onFocus={onFocus} createWorld={create} />;
    let r!: ReturnType<typeof render>;
    await act(async () => { r = render(el(3)); });
    fireEvent.click(screen.getAllByTestId('w3d-chip')[2]);
    for (let i = 0; i < 4; i++) await act(async () => { now += 100; cbs.at(-1)!(now); });
    expect(screen.getAllByTestId('w3d-chip')[2].getAttribute('aria-pressed')).toBe('true');
    expect(onFocus).toHaveBeenLastCalledWith('idea:3');
    await act(async () => { r.rerender(el(2)); });
    for (let i = 0; i < 4; i++) await act(async () => { now += 100; cbs.at(-1)!(now); });
    expect(screen.getAllByTestId('w3d-chip')).toHaveLength(2);
    expect(screen.getByTestId('w3d-chip-auto').getAttribute('aria-pressed')).toBe('true');
    expect(onFocus.mock.calls.at(-1)![0]).not.toBe('idea:3');
    expect(['idea:1', 'idea:2']).toContain(onFocus.mock.calls.at(-1)![0]);
    raf.mockRestore(); perf.mockRestore();
  });
  it('after a failed frame the clock loop stays dead, even when visibilitychange fires', async () => {
    const cbs: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cbs.push(cb); return cbs.length; });
    const { w, create } = fakeWorld(); w.setStages.mockImplementation(() => { throw new Error('boom'); });
    const onFallback = vi.fn();
    await act(async () => { render(<Workflow3D line={build('review', 'active')} onOpenChat={() => {}} onFallback={onFallback} createWorld={create} />); });
    await act(async () => { cbs.splice(0).forEach((cb) => cb(1100)); });
    expect(onFallback).toHaveBeenCalledWith('boom');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(cbs).toHaveLength(0); expect(w.setStages).toHaveBeenCalledTimes(1);
    raf.mockRestore();
  });
  it('reports the root it plays to onFocus (for the header step chain)', async () => {
    const { create } = fakeWorld(); const onFocus = vi.fn();
    await act(async () => { render(<Workflow3D line={build('review', 'active')} onOpenChat={() => {}} onFallback={() => {}} onFocus={onFocus} createWorld={create} />); });
    expect(onFocus).toHaveBeenLastCalledWith('idea:1');
  });
  it('lag label + ⏭ Catch up after a jump; clicking catches up', async () => {
    const { create } = fakeWorld();
    let r!: ReturnType<typeof render>;
    await act(async () => { r = render(<Workflow3D line={build('queued', 'waiting')} onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
    await act(async () => { r.rerender(<Workflow3D line={build('assemble', 'done')} onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
    expect(screen.getByTestId('w3d-lag').textContent).toMatch(/⏱ lag \d+s/);
    fireEvent.click(screen.getByRole('button', { name: /Catch up/ }));
    expect(screen.queryByTestId('w3d-lag')).toBeNull();
  });
  it('speed scales how fast the queue plays (demo ×4)', async () => {
    const lagAfter2s = async (speed: number) => {
      const cbs: FrameRequestCallback[] = [];
      const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cbs.push(cb); return cbs.length; });
      let now = 1000; const perf = vi.spyOn(performance, 'now').mockImplementation(() => now);
      const { create } = fakeWorld();
      let r!: ReturnType<typeof render>;
      await act(async () => { r = render(<Workflow3D line={build('queued', 'waiting')} speed={speed} onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
      await act(async () => { r.rerender(<Workflow3D line={build('assemble', 'done')} speed={speed} onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
      const lag = () => Number(/lag (\d+)s/.exec(screen.getByTestId('w3d-lag').textContent ?? '')?.[1]);
      for (let i = 0; i < 2; i++) await act(async () => { now += 100; cbs.at(-1)!(now); });   // prime the clock + one overlay refresh
      const before = lag();
      for (let i = 0; i < 20; i++) await act(async () => { now += 100; cbs.at(-1)!(now); });   // 2 s of frames
      const played = before - lag();
      raf.mockRestore(); perf.mockRestore(); cleanup();
      return played;
    };
    const one = await lagAfter2s(1), four = await lagAfter2s(4);
    expect(one).toBeGreaterThanOrEqual(1); expect(one).toBeLessThanOrEqual(3);
    expect(four).toBeGreaterThanOrEqual(7);
  });
  it('❓ / 👋 bubbles open the chat', async () => {
    const open = vi.fn(); const { create } = fakeWorld();
    const l = line([U('idea:1', 'idea', 'brainstorm', 'waiting')], { awaiting: { station: 'brainstorm', unitId: 'idea:1', since: '', text: 'ổn chưa?' } });
    await act(async () => { render(<Workflow3D line={l} onOpenChat={open} onFallback={() => {}} createWorld={create} />); });
    fireEvent.click(screen.getByTestId('w3d-wait'));
    expect(open).toHaveBeenCalled();
  });
  it('engineer state follows the line (setEngineer with the new 👋 flag)', async () => {
    const { w, create } = fakeWorld();
    const l0 = line([U('idea:1', 'idea', 'brainstorm', 'active')]);
    const l1 = line([U('idea:1', 'idea', 'brainstorm', 'waiting')], { awaiting: { station: 'brainstorm', unitId: 'idea:1', since: '', text: 'ổn chưa?' } });
    let r!: ReturnType<typeof render>;
    await act(async () => { r = render(<Workflow3D line={l0} onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
    await act(async () => { r.rerender(<Workflow3D line={l1} onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
    expect(w.setEngineer).toHaveBeenLastCalledWith({ running: false, wait: true });
  });
  it('more than 8 ideas: +N chip', async () => {
    const many = Array.from({ length: 10 }, (_, k) => U(`idea:${k + 1}`, 'idea', 'brainstorm', 'waiting', { rootId: `idea:${k + 1}` }));
    const { create } = fakeWorld();
    await act(async () => { render(<Workflow3D line={line(many)} onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
    expect(screen.getByTestId('w3d-hidden').textContent).toBe('+2');
  });
  it('world creation fails (no WebGL / 404): onFallback', async () => {
    const fb = vi.fn();
    await act(async () => { render(<Workflow3D line={build('queued', 'waiting')} onOpenChat={() => {}} onFallback={fb} createWorld={async () => { throw new Error('WebGL not available'); }} />); });
    expect(fb).toHaveBeenCalledWith('WebGL not available');
  });
  it('a rejection after unmount does not call onFallback', async () => {
    const fb = vi.fn(); let reject!: (e: Error) => void;
    const create = () => new Promise<never>((_, rj) => { reject = rj; });
    let r!: ReturnType<typeof render>;
    await act(async () => { r = render(<Workflow3D line={build('queued', 'waiting')} onOpenChat={() => {}} onFallback={fb} createWorld={create} />); });
    r.unmount();
    await act(async () => { reject(new Error('late')); });
    expect(fb).not.toHaveBeenCalled();
  });
  it('frames + status follow what has played: task 1 stays current until its taskDone scene has played (final review #5)', async () => {
    const { create } = fakeWorld();
    const two = (st1: LineUnit['station'], state1: LineUnit['state']) => line([
      U('idea:1', 'idea', 'brainstorm', 'done'), U('plan:p', 'plan', 'planned', 'done', { parentId: 'idea:1', total: 2 }),
      U('task:p#1', 'task', st1, state1, { parentId: 'plan:p', title: 'One' }), U('task:p#2', 'task', 'queued', 'waiting', { parentId: 'plan:p', title: 'Two' }),
    ]);
    let r!: ReturnType<typeof render>;
    await act(async () => { r = render(<Workflow3D line={two('queued', 'waiting')} onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
    await act(async () => { r.rerender(<Workflow3D line={two('assemble', 'done')} onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
    expect(screen.getAllByTestId('w3d-cell').map((c) => c.getAttribute('data-state'))).toEqual(['current', 'todo']);
    expect(screen.getByTestId('w3d-status').textContent).toContain('Task 1/2 · Implement');
    fireEvent.click(screen.getByRole('button', { name: /Catch up/ }));
    expect(screen.getAllByTestId('w3d-cell').map((c) => c.getAttribute('data-state'))).toEqual(['done', 'todo']);
  });
  it('👋 shows for any waiting stage, not only the focused one (final review #6)', async () => {
    const open = vi.fn(); const { create } = fakeWorld();
    const l = line([U('idea:1', 'idea', 'brainstorm', 'waiting'), U('idea:2', 'idea', 'brainstorm', 'active', { rootId: 'idea:2' })],
      { awaiting: { station: 'brainstorm', unitId: 'idea:1', since: '', text: 'ổn chưa?' } });
    await act(async () => { render(<Workflow3D line={l} onOpenChat={open} onFallback={() => {}} createWorld={create} />); });
    fireEvent.click(screen.getByTestId('w3d-wait'));
    expect(open).toHaveBeenCalled();
  });
  it('a frame error in the world falls back to 2D (final review #4)', async () => {
    const fb = vi.fn(); let onError!: (r: string) => void;
    const create = vi.fn(async (_h: HTMLElement, o: { onError?(r: string): void }) => { onError = o.onError!; return fakeWorld().w; });
    await act(async () => { render(<Workflow3D line={build('queued', 'waiting')} onOpenChat={() => {}} onFallback={fb} createWorld={create} />); });
    act(() => onError('boom'));
    expect(fb).toHaveBeenCalledWith('boom');
  });
  it('clicking or double-clicking the scene never pins an idea: chips only (Ruling R13)', async () => {
    const w = { ...fakeWorld().w, pick: vi.fn(() => 'idea:1') };
    const two = line([U('idea:1', 'idea', 'brainstorm', 'active'), U('idea:2', 'idea', 'brainstorm', 'waiting', { rootId: 'idea:2' })]);
    await act(async () => { render(<Workflow3D line={two} onOpenChat={() => {}} onFallback={() => {}} createWorld={async () => w} />); });
    expect(screen.getByTestId('w3d-chip-auto').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('w3d-host'), { clientX: 40, clientY: 50 });
    fireEvent.doubleClick(screen.getByTestId('w3d-host'), { clientX: 40, clientY: 50 });
    expect(w.pick).not.toHaveBeenCalled();
    expect(screen.getByTestId('w3d-chip-auto').getAttribute('aria-pressed')).toBe('true');
  });
  it('the world gets what has played (shown) next to the present (final review I1)', async () => {
    const cbs: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cbs.push(cb); return cbs.length; });
    let now = 1000; const perf = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const { w, create } = fakeWorld();
    const two = (st1: LineUnit['station'], state1: LineUnit['state']) => line([
      U('idea:1', 'idea', 'brainstorm', 'done'), U('plan:p', 'plan', 'planned', 'done', { parentId: 'idea:1', total: 2 }),
      U('task:p#1', 'task', st1, state1, { parentId: 'plan:p', title: 'One' }), U('task:p#2', 'task', 'queued', 'waiting', { parentId: 'plan:p', title: 'Two' }),
    ]);
    let r!: ReturnType<typeof render>;
    await act(async () => { r = render(<Workflow3D line={two('implement', 'active')} onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
    await act(async () => { r.rerender(<Workflow3D line={two('assemble', 'done')} onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
    await act(async () => { now += 50; cbs.at(-1)!(now); });
    const v = w.setStages.mock.calls.at(-1)![0][0];
    expect(v.state.tasks[0].station).toBe('done');
    expect(v.shown.tasks[0].station).not.toBe('done');
    raf.mockRestore(); perf.mockRestore();
  });
  it('parallel tasks: every running cell current; status names them (spec §6)', async () => {
    const { create } = fakeWorld();
    const T3 = (n: number, station: LineUnit['station'], state: LineUnit['state']) => U(`task:p#${n}`, 'task', station, state, { parentId: 'plan:p', title: `T${n}` });
    const par = line([U('idea:1', 'idea', 'brainstorm', 'done'), U('plan:p', 'plan', 'planned', 'done', { parentId: 'idea:1', total: 4 }),
      T3(1, 'assemble', 'done'), T3(2, 'implement', 'active'), T3(3, 'implement', 'active'), T3(4, 'queued', 'waiting')]);
    await act(async () => { render(<Workflow3D line={par} onOpenChat={() => {}} onFallback={() => {}} createWorld={create} />); });
    expect(screen.getAllByTestId('w3d-cell').map((c) => c.getAttribute('data-state'))).toEqual(['done', 'current', 'current', 'todo']);
    expect(screen.getByTestId('w3d-status').textContent).toContain('Task 2, 3/4 · Implement');
  });
});

describe('statusOf with parallel tasks (spec §6)', () => {
  const T = (i: number, station: TaskView['station']): TaskView => ({ i, unitId: `t${i}`, title: `T${i}`, station, active: station !== 'done' && station !== 'queued', fixRounds: 0 });
  const B = (tasks: TaskView[]): StageState => ({ rootId: 'idea:1', title: 'x', phase: 'build', since: null, n: 7, tasks, bounded: false, finalFix: false, wait: null, ask: false, running: true });
  it('one task: unchanged', () => expect(statusOf(B([T(1, 'done'), T(2, 'review')]), 'rocket')).toBe('Task 2/7 · Review'));
  it('same station', () => expect(statusOf(B([T(3, 'implement'), T(5, 'implement')]), 'rocket')).toBe('Task 3, 5/7 · Implement'));
  it('mixed stations', () => expect(statusOf(B([T(3, 'implement'), T(5, 'review')]), 'rocket')).toBe('Task 3 Implement · 5 Review'));
  it('more than the pad shows: +N', () => {
    expect(statusOf(B([3, 5, 6, 7].map((i) => T(i, 'implement'))), 'rocket')).toBe('Task 3, 5, 6 +1/7 · Implement');
    expect(statusOf(B([T(3, 'implement'), T(5, 'review'), T(6, 'fix'), T(7, 'fix')]), 'rocket')).toBe('Task 3 Implement · 5 Review · 6 Fix +1');
  });
});
