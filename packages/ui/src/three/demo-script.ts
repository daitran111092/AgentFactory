// Demo line for the 3D skin (`?demo=3d`): one scripted superpowers work, brainstorm → ready to launch, as the reported
// line would show it. Step times follow the scene lengths (stage-queue FIXED), so the queue plays every scene with no lag.
import { t } from '@af/shared';
import type { LineStation, LineUnit, SessionLineDTO } from '@af/shared';
import type { PhaseKey } from './stage-script.ts';

export interface DemoStep { at: number; label: string; phase: PhaseKey }
export const DEMO_STEPS: DemoStep[] = [
  { at: 0, label: 'Brainstorm', phase: 'brainstorm' },
  { at: 6, label: 'Spec → hologram', phase: 'hologram' },
  { at: 14, get label() { return t('three.demoPlan'); }, phase: 'planning' },
  { at: 20, label: 'Build · Task 1', phase: 'build' },
  { at: 36, get label() { return t('three.demoTask2'); }, phase: 'build' },
  { at: 58, label: 'Task 3', phase: 'build' },
  { at: 74, get label() { return t('three.demoAssemble'); }, phase: 'final' },
  { at: 81, label: 'Finish', phase: 'finish' },
  { at: 87, label: 'Ready to launch', phase: 'ready' },
];
/** Script length of one stage (s), and how much later each further stage starts. */
export const DEMO_END = 90, STAGE_GAP = 30;

const SPEC = 6, PLANNING = 14, BUILD = 20, FINAL = 74, FINISH = 81, READY = 87;
/** Task stations as [until, station] runs; after the last run the task is done. */
const TASKS: { title: string; runs: [number, LineStation][]; fixAt?: number }[] = [
  { get title() { return t('three.demoTask1Title'); }, runs: [[32, 'implement'], [36, 'review']] },
  { get title() { return t('three.demoTask2Title'); }, runs: [[36, 'queued'], [47, 'implement'], [51, 'review'], [54, 'fix'], [58, 'review']], fixAt: 51 },
  { get title() { return t('three.demoTask3Title'); }, runs: [[58, 'queued'], [70, 'implement'], [74, 'review']] },
];
const at = (s: number) => new Date(Date.UTC(2026, 9, 4, 12, 0, Math.max(0, Math.floor(s)))).toISOString();

function stageUnits(k: number, s: number): LineUnit[] {
  const key = `W${k}`, idea = `idea:${key}`, spec = `spec:${key}`, plan = `plan:${key}`;
  const out: LineUnit[] = [{ id: idea, kind: 'idea', title: `Demo ${k}`, parentId: null, rootId: idea, since: at(s), station: 'brainstorm', state: s < SPEC ? 'active' : 'done' }];
  if (s < SPEC) return out;
  out.push({ id: spec, kind: 'spec', title: `Spec ${k}`, parentId: idea, rootId: idea, since: null, path: `/demo/docs/specs/demo-${k}.md`,
    station: s >= PLANNING && s < BUILD ? 'plan' : 'spec', state: s < BUILD ? 'active' : 'done' });
  if (s < BUILD) return out;
  const tasks = TASKS.map((task, i): LineUnit => {
    const run = task.runs.find(([until]) => s < until);
    const station: LineStation = run ? run[1] : 'assemble';
    return { id: `task:${key}:T${i + 1}`, kind: 'task', tag: `T${i + 1}`, title: task.title, parentId: plan, rootId: idea, since: null, station,
      state: !run ? 'done' : station === 'queued' ? 'waiting' : 'active', ...(task.fixAt !== undefined && s >= task.fixAt ? { fixRounds: 1 } : {}) };
  });
  const doneCount = tasks.filter((u) => u.state === 'done').length;
  out.push({ id: plan, kind: 'plan', title: `Plan ${k}`, parentId: spec, rootId: idea, since: null, path: `/demo/docs/plans/demo-${k}.md`,
    station: 'planned', state: 'done', total: tasks.length, doneCount }, ...tasks);
  if (s < FINAL) return out;
  const station: LineStation = s < FINISH ? 'final' : s < READY ? 'finish' : 'delivered';
  out.push({ id: `rocket:${key}`, kind: 'rocket', title: `Demo ${k}`, parentId: plan, rootId: idea, since: null, station,
    state: station === 'delivered' ? 'done' : 'active', total: tasks.length, doneCount, ...(station === 'delivered' ? { outcome: 'released' as const } : {}) });
  return out;
}

/** The demo line `t` seconds in: `stages` copies of the script, stage i starting i·STAGE_GAP later. */
export function demoLine(t: number, stages = 1): SessionLineDTO {
  const units = Array.from({ length: stages }, (_, i) => t - i * STAGE_GAP).flatMap((s, i) => (s >= 0 ? stageUnits(i + 1, s) : []));
  return { sessionId: 'demo-3d', mode: 'superpowers', units, workers: [], asks: [], recent: [], warning: null, awaiting: null, updatedAt: at(t) };
}
