import type { LineUnit, RocketOutcome, SessionLineDTO } from '@af/shared';
import { buildWorkTree } from '../line/work-tree.ts';

export type PhaseKey = 'brainstorm' | 'hologram' | 'planning' | 'build' | 'assembled' | 'final' | 'finish' | 'ready';
export const PHASE_RANK: Record<PhaseKey, number> = { brainstorm: 0, hologram: 1, planning: 2, build: 3, assembled: 4, final: 5, finish: 6, ready: 7 };
export type TaskStation = 'queued' | 'implement' | 'review' | 'fix' | 'done';
export interface TaskView { i: number; unitId: string; title: string; station: TaskStation; active: boolean; fixRounds: number }
export interface StageState {
  rootId: string; title: string; phase: PhaseKey; since: string | null;
  n: number; tasks: TaskView[]; bounded: boolean;
  finalFix: boolean; outcome?: RocketOutcome;
  wait: string | null; ask: boolean; running: boolean;
}
export interface Skin3D { kind: 'cloud' | 'stages'; stages: StageState[]; hidden: number; engineer: { running: boolean; wait: boolean } }
export const MAX_STAGES = 8;

const isStageRoot = (u: LineUnit) => u.id.startsWith('idea:');
const taskNo = (u: LineUnit, k: number) => Number(/#(\d+)$/.exec(u.id)?.[1] ?? k + 1);
const stationOf = (u: LineUnit): TaskStation =>
  u.state === 'done' || u.station === 'assemble' ? 'done' : u.station === 'review' ? 'review' : u.station === 'fix' ? 'fix' : u.station === 'implement' ? 'implement' : 'queued';

/** Stages of one session line (spec §5): one per idea root, newest MAX_STAGES kept. */
export function deriveStages(line: SessionLineDTO): Skin3D {
  const running = line.units.some((u) => u.state === 'active') || line.workers.some((w) => w.active !== false);
  const engineer = { running, wait: !!line.awaiting };
  if (line.mode !== 'superpowers') return { kind: 'cloud', stages: [], hidden: 0, engineer };
  const roots = buildWorkTree(line).map((n) => n.unit).filter(isStageRoot);
  let stages = roots.map((r) => stageOf(line, r));
  // ❓ asks only carry a station: the stage with an open unit there (running first, else newest).
  for (const a of line.asks) {
    const at = stages.filter((s) => line.units.some((u) => u.rootId === s.rootId && u.state !== 'done' && u.station === a.station));
    const pick = at.find((s) => s.running) ?? at.at(-1);
    if (pick) pick.ask = true;
  }
  const hidden = Math.max(0, stages.length - MAX_STAGES);
  stages = stages.slice(hidden);
  return { kind: 'stages', stages, hidden, engineer };
}

function stageOf(line: SessionLineDTO, root: LineUnit): StageState {
  const branch = line.units.filter((u) => u.rootId === root.id);
  const last = (k: LineUnit['kind']) => branch.filter((u) => u.kind === k).at(-1);
  const rocket = last('rocket'), plan = last('plan'), spec = last('spec');
  const planTasks = plan ? branch.filter((u) => u.kind === 'task' && u.parentId === plan.id) : [];
  // No plan: tasks the agent reported straight under the idea / spec (as the 2D work tree), else derive-line's generic one.
  const looseTasks = plan ? [] : branch.filter((u) => u.kind === 'task' && !u.id.startsWith('task:idea:'));
  const bounded = !plan && !looseTasks.length && branch.find((u) => u.kind === 'task' && u.id.startsWith('task:idea:'));
  const taskUnits = planTasks.length ? planTasks : looseTasks.length ? looseTasks : bounded ? [bounded] : [];
  const tasks: TaskView[] = taskUnits.map((u, k) => ({ i: taskNo(u, k), unitId: u.id, title: u.title, station: stationOf(u), active: u.state === 'active', fixRounds: u.fixRounds ?? 0 }))
    .sort((a, b) => a.i - b.i);
  const base: StageState = {
    rootId: root.id, title: root.title, phase: 'brainstorm', since: root.since, n: tasks.length, tasks, bounded: !!bounded,
    finalFix: false, wait: line.awaiting?.unitId && branch.some((u) => u.id === line.awaiting!.unitId) ? line.awaiting.text : null,
    ask: false,
    running: branch.some((u) => u.state === 'active') || line.workers.some((w) => w.active !== false && w.unitId !== undefined && branch.some((u) => u.id === w.unitId)),
  };
  if (rocket) {
    const phase: PhaseKey = rocket.station === 'delivered' ? 'ready' : rocket.station === 'finish' ? 'finish' : rocket.station === 'final' ? 'final' : 'assembled';
    const finalFix = phase === 'final' && line.workers.some((w) => w.active !== false && /\bfix/i.test(w.description) && /\bfinal\b/i.test(w.description));
    return { ...base, phase, finalFix, ...(rocket.outcome ? { outcome: rocket.outcome } : {}) };
  }
  if (tasks.length) return { ...base, phase: tasks.every((t) => t.station === 'done') && !bounded ? 'assembled' : 'build' };
  if (plan) return { ...base, phase: plan.station === 'plan' ? 'planning' : 'hologram' };
  if (spec) return { ...base, phase: spec.station === 'plan' ? 'planning' : 'hologram' };
  return base;
}
