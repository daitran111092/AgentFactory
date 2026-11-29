import { describe, it, expect } from 'vitest';
import { poseOf, doneTasks, SPIN } from '../src/three/director.ts';
import type { Scene } from '../src/three/stage-queue.ts';
import type { StageState } from '../src/three/stage-script.ts';

const G = (s: Scene, k = 0.4, done: number[] = []) => poseOf(s, k, 0, 'gundam', new Set(done));
const ALL: Scene[] = [{ k: 'cloud', since: null }, { k: 'project' }, { k: 'hologram' }, { k: 'planning' }, { k: 'split', n: 3 }, { k: 'grid' },
  { k: 'weld', task: 2, layer: 'clay' }, { k: 'polish', task: 2 }, { k: 'review', task: 2 }, { k: 'fix', task: 2 }, { k: 'taskDone', task: 2 },
  { k: 'assemble', n: 3 }, { k: 'assembled' }, { k: 'finalReview', fix: false }, { k: 'finalReview', fix: true }, { k: 'finish' }, { k: 'ready' }];

describe('gundam poses (spec §5)', () => {
  it('never uses arms, the pad centre or the tower; rocket poses carry the new neutral fields', () => {
    for (const s of ALL) for (const k of [0, 0.5, 1]) {
      const p = G(s, k);
      expect(p.arms).toBe('hidden'); expect(p.tower).toBeNull(); expect(p.partAt).toBeNull();
      expect(p.layout === 'home' || p.rocket === 'none').toBe(true);
    }
    expect(poseOf({ k: 'weld', task: 1, layer: 'clay' }, 0.4)).toMatchObject({ crew: 'hidden', hover: 0, wave: null, focus: null });
  });
  it('builds in place: drones work, no spin; done chunks final, the rest a hologram', () => {
    for (const s of [{ k: 'weld', task: 2, layer: 'rough' }, { k: 'polish', task: 2 }, { k: 'fix', task: 2 }] as Scene[]) {
      expect(G(s, 0.4, [1])).toMatchObject({ crew: 'work', spin: 0, focus: 2, layout: 'home', look: { all: 'holo', done: [1] } });
    }
    expect(G({ k: 'weld', task: 2, layer: 'rough' }, 0.25).look.part).toEqual({ i: 2, look: 'clay', clip: { below: 'rough', y01: 0.25 } });
    expect(G({ k: 'grid' }, 0, [1, 2])).toMatchObject({ crew: 'perch', spin: 0, rocket: 'parts', look: { all: 'holo', done: [1, 2] } });
  });
  it('spins only while the laser reviews; drones perch then (they are the projector)', () => {
    expect(G({ k: 'review', task: 2 })).toMatchObject({ spin: SPIN, crew: 'perch', xray: true, beams: true, focus: 2 });
    expect(G({ k: 'finalReview', fix: false })).toMatchObject({ spin: SPIN, crew: 'perch', xray: true });
    expect(G({ k: 'finalReview', fix: true })).toMatchObject({ spin: 0, crew: 'work' });
    for (const s of [{ k: 'split', n: 3 }, { k: 'grid' }, { k: 'taskDone', task: 2 }, { k: 'assemble', n: 3 }, { k: 'assembled' }, { k: 'finish' }, { k: 'ready' }] as Scene[]) expect(G(s).spin).toBe(0);
  });
  it('taskDone flashes the chunk in place; assemble is an aura wave', () => {
    const d = G({ k: 'taskDone', task: 2 }, 0.2); expect(d.glow.part!.s).toBeGreaterThan(1.5); expect(d.focus).toBe(2); expect(d.look.part).toEqual({ i: 2, look: 'final' });
    expect(G({ k: 'assemble', n: 3 }, 0.7)).toMatchObject({ wave: 0.7, look: { all: 'final' } });
  });
  it('finish lifts off (hover 0 → 1, flame up), ready hovers with feet flames and a shake', () => {
    expect(G({ k: 'finish' }, 0).hover).toBe(0); expect(G({ k: 'finish' }, 1).hover).toBe(1);
    expect(G({ k: 'finish' }, 0.5).hover).toBeGreaterThan(0);
    for (const k of [0, 0.5, 1]) expect(G({ k: 'finish' }, k).flame).toBeCloseTo(0.3 + 0.6 * k, 6);   // thrust builds as it lifts
    expect(G({ k: 'ready' })).toMatchObject({ hover: 1, flame: 0.9, shake: 0.0015, engineer: 'cheer', glow: { all: 1 } });
  });
  it('doneTasks: station done, plus the finishing task past half way', () => {
    const st = { tasks: [{ i: 1, station: 'done' }, { i: 2, station: 'review' }] } as unknown as StageState;
    expect([...doneTasks({ k: 'grid' }, 0, st)]).toEqual([1]);
    expect([...doneTasks({ k: 'taskDone', task: 2 }, 0.6, st)].sort()).toEqual([1, 2]);
    expect([...doneTasks({ k: 'taskDone', task: 2 }, 0.2, st)]).toEqual([1]);
  });
});
