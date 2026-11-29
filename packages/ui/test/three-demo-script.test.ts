import { describe, it, expect } from 'vitest';
import { DEMO_END, DEMO_STEPS, STAGE_GAP, demoLine } from '../src/three/demo-script.ts';
import { PHASE_RANK, deriveStages } from '../src/three/stage-script.ts';
import { buildWorkTree } from '../src/line/work-tree.ts';

const phaseAt = (t: number, stages = 1, i = 0) => deriveStages(demoLine(t, stages)).stages[i];

describe('3D demo script', () => {
  it('one stage walks brainstorm → hologram → planning → build → final → finish → ready, never backwards', () => {
    const seen: string[] = [];
    let rank = -1;
    for (let t = 0; t <= DEMO_END; t += 0.5) {
      const s = phaseAt(t);
      expect(PHASE_RANK[s.phase]).toBeGreaterThanOrEqual(rank);
      rank = PHASE_RANK[s.phase];
      if (seen.at(-1) !== s.phase) seen.push(s.phase);
    }
    expect(seen).toEqual(['brainstorm', 'hologram', 'planning', 'build', 'final', 'finish', 'ready']);
    expect(phaseAt(DEMO_END)).toMatchObject({ phase: 'ready', outcome: 'released', n: 3 });
  });
  it('titles are hero-neutral ("Demo N"), so the 🤖 demo is not called a rocket (final review #6)', () => {
    const titles = demoLine(DEMO_END).units.filter((u) => u.kind === 'idea' || u.kind === 'rocket').map((u) => u.title);
    expect(titles.length).toBeGreaterThan(0);
    for (const t of titles) { expect(t).toMatch(/^Demo \d+$/); }
  });
  it('build: each task goes implement → review → done; task 2 has one fix round', () => {
    const stations = new Map<number, string[]>();
    for (let t = 0; t <= DEMO_END; t += 0.5) {
      const s = phaseAt(t);
      if (!s.tasks.length) continue;
      for (const k of s.tasks) { const l = stations.get(k.i) ?? []; if (l.at(-1) !== k.station) l.push(k.station); stations.set(k.i, l); }
    }
    expect(stations.get(1)).toEqual(['implement', 'review', 'done']);
    expect(stations.get(2)).toEqual(['queued', 'implement', 'review', 'fix', 'review', 'done']);
    expect(stations.get(3)).toEqual(['queued', 'implement', 'review', 'done']);
    expect(phaseAt(DEMO_END).tasks.find((k) => k.i === 2)?.fixRounds).toBe(1);
  });
  it('steps are in time order, start at 0 and each lands on its phase', () => {
    expect(DEMO_STEPS[0].at).toBe(0);
    for (let i = 1; i < DEMO_STEPS.length; i++) expect(DEMO_STEPS[i].at).toBeGreaterThan(DEMO_STEPS[i - 1].at);
    for (const s of DEMO_STEPS) expect(phaseAt(s.at + 0.01).phase).toBe(s.phase);
    expect(DEMO_STEPS.at(-1)!.phase).toBe('ready');
  });
  it('several stages run the same script, each STAGE_GAP later; the newest stays in brainstorm for a while', () => {
    const l = demoLine(2 * STAGE_GAP + 1, 3);
    const st = deriveStages(l).stages;
    expect(st.map((s) => s.rootId)).toEqual(['idea:W1', 'idea:W2', 'idea:W3']);
    expect(st[2].phase).toBe('brainstorm');
    expect(PHASE_RANK[st[1].phase]).toBeGreaterThan(PHASE_RANK.brainstorm);
    expect(st[0].tasks.filter((k) => k.station === 'done').length).toBeGreaterThan(st[1].tasks.filter((k) => k.station === 'done').length);
    expect(deriveStages(demoLine(-1, 3)).stages).toHaveLength(0);           // nothing before the start
    expect(buildWorkTree(demoLine(DEMO_END + 2 * STAGE_GAP, 3))).toHaveLength(3);
  });
  it('the engineer runs until the last stage is delivered', () => {
    expect(deriveStages(demoLine(10)).engineer.running).toBe(true);
    expect(deriveStages(demoLine(DEMO_END)).engineer.running).toBe(false);
  });
});
