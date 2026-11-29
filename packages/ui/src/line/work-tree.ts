import { t as tr } from '@af/shared';
import type { LineStation, LineUnit, SessionLineDTO } from '@af/shared';
import { rootColor } from './line-scene.ts';

/** One step of a work tree branch (spec work-units §4); `split` is the splitter, which has no LineStation of its own. */
export type StepKey = 'brainstorm' | 'spec' | 'plan' | 'split' | 'implement' | 'review' | 'fix' | 'assemble' | 'final' | 'finish' | 'delivered';
export type StepStatus = 'done' | 'current' | 'todo';
/** `wait`: the session waits for your approval at this step (👋). */
export interface TreeStep { station: StepKey; label: string; status: StepStatus; wait?: boolean }
export interface TreeNode {
  unit: LineUnit;
  color: string;
  steps: TreeStep[];
  /** Label of the furthest current step ('waiting' when nothing started; all done: last step, 'done' for a task). */
  current: string;
  /** Root: the tasks listed under its Implement step. Task: none. */
  children: TreeNode[];
  /** The branch waits for your approval (👋): the asking sentence; `current` then reads "👋 awaiting approval". */
  wait?: string;
}

/** Step names: the belt's English machine names in title case (SPLITTER → Splitter…), plus "Ready to launch" for the dock. */
const LABEL: Record<StepKey, string> = {
  brainstorm: 'Brainstorm', spec: 'Spec', plan: 'Plan', split: 'Splitter', implement: 'Implement', review: 'Review',
  fix: 'Fix', assemble: 'Assembler', final: 'Final', finish: 'Finish', delivered: 'Ready to launch',
};
const ORDER: StepKey[] = ['brainstorm', 'spec', 'plan', 'split', 'implement', 'review', 'fix', 'assemble', 'final', 'finish', 'delivered'];
const STEP_OF: Record<LineStation, StepKey> = {
  brainstorm: 'brainstorm', spec: 'spec', plan: 'plan', planned: 'plan', queued: 'split', implement: 'implement', review: 'review',
  fix: 'fix', assemble: 'assemble', final: 'final', finish: 'finish', delivered: 'delivered',
};
const rank = (k: StepKey) => ORDER.indexOf(k);
/** The template step a station falls on: itself, else the nearest earlier step the template has. */
const placeIn = (keys: StepKey[], k: StepKey): StepKey | null =>
  keys.filter((x) => rank(x) <= rank(k)).at(-1) ?? null;

/** Where an open task sits along the task steps (fix loops back to review; queued is already split, waiting to be implemented). */
const TASK_LANE: StepKey[] = ['implement', 'review', 'assemble'];
/** A split task waiting its turn counts at Implement: the Splitter is done once the tasks exist. */
const taskStep = (u: LineUnit): StepKey => (u.kind === 'task' && u.station === 'queued' ? 'implement' : STEP_OF[u.station]);
const isGenericBounded = (u: LineUnit) => u.kind === 'task' && u.id.startsWith('task:idea:');

/** `own`: per-step statuses decided elsewhere (the task steps of a branch with tasks), overriding the furthest-step rule. */
function withStatus(keys: StepKey[], current: Set<StepKey>, allDone: boolean, own: Map<StepKey, StepStatus> = new Map()):
  { steps: TreeStep[]; current: string } {
  const far = Math.max(-1, ...[...current].map(rank));
  const steps = keys.map((k): TreeStep => ({
    station: k, label: LABEL[k],
    status: allDone ? 'done' : own.get(k) ?? (current.has(k) ? 'current' : rank(k) < far ? 'done' : 'todo'),
  }));
  const label = allDone ? LABEL[keys.at(-1)!] : far >= 0 ? LABEL[ORDER[far]] : tr('worktree.waiting');
  return { steps, current: label };
}

function taskNode(t: LineUnit, inPlan: boolean): TreeNode {
  const keys: StepKey[] = ['implement', 'review'];
  if (t.station === 'fix' || t.fixRounds) keys.push('fix');
  if (inPlan) keys.push('assemble');
  const at = t.state === 'done' || t.station === 'queued' ? null : placeIn(keys, STEP_OF[t.station]);
  const st = withStatus(keys, new Set(at ? [at] : []), t.state === 'done');
  return { unit: t, color: rootColor(t.rootId), children: [], ...st, current: t.state === 'done' ? tr('worktree.done') : st.current };
}

/**
 * The right-hand work tree (spec work-units §4): one node per root unit with the steps its branch goes through,
 * done / current / todo by the furthest station any open unit of the branch sits at; the Implement step lists the tasks.
 */
export function buildWorkTree(line: SessionLineDTO): TreeNode[] {
  const byId = new Map(line.units.map((u) => [u.id, u]));
  const kids = new Map<string, LineUnit[]>();
  for (const u of line.units) if (u.parentId && byId.has(u.parentId)) kids.set(u.parentId, [...(kids.get(u.parentId) ?? []), u]);
  // Not roots: the empty catch-all idea:0, and an idea segment consumed without children (its work went to a backlog item).
  const roots = line.units.filter((u) => (!u.parentId || !byId.has(u.parentId))
    && !(u.kind === 'idea' && !kids.has(u.id) && (u.id === 'idea:0' || u.state === 'done')));

  return roots.map((root) => {
    const branch: LineUnit[] = [];
    for (const q = [root]; q.length;) { const u = q.shift()!; branch.push(u); q.push(...(kids.get(u.id) ?? [])); }
    const plans = branch.filter((u) => u.kind === 'plan');
    const planTasks = branch.filter((u) => u.kind === 'task' && plans.some((p) => p.id === u.parentId));
    const tasks = branch.filter((u) => u.kind === 'task' && u !== root && !isGenericBounded(u));
    const hasPlan = plans.length > 0;
    const keys: StepKey[] = ['brainstorm'];
    if (branch.some((u) => u.kind === 'spec')) keys.push('spec');
    if (hasPlan) keys.push('plan');
    if (hasPlan || tasks.length) keys.push('split');
    keys.push('implement', 'review');
    if (hasPlan) keys.push('assemble', 'final', 'finish');
    keys.push('delivered');
    // A backlog item still only in its file sits at its section's step; the steps before it show ✔ (spec work-units §1).
    const shown = keys;

    const current = new Set<StepKey>();
    for (const u of branch) {
      if (u.state === 'done' || kids.has(u.id)) continue; // handed off to its children, or finished
      const k = placeIn(shown, taskStep(u));
      if (k) current.add(k);
    }
    // Task steps follow the tasks: current while any open task is there, done once every task is done or past it.
    const byTasks = new Map<StepKey, StepStatus>();
    if (tasks.length) {
      if (shown.includes('split')) byTasks.set('split', 'done');
      // The branch's open generic task (not listed as a child) still holds its step.
      const lane = branch.filter((u) => u.kind === 'task' && u !== root);
      const pos = lane.map((t) => (t.state === 'done' ? null : placeIn(TASK_LANE, taskStep(t))));
      for (const k of ['implement', 'review', 'assemble'] as const) {
        if (!shown.includes(k)) continue;
        byTasks.set(k, pos.some((p) => p === k) ? 'current' : pos.every((p) => p === null || rank(p) > rank(k)) ? 'done' : 'todo');
      }
    }
    const allDone = branch.every((u) => u.state === 'done' || kids.has(u.id)) && current.size === 0;
    const st = withStatus(shown, current, allDone, byTasks);
    const children = tasks.map((t) => taskNode(t, planTasks.includes(t)));
    const aw = line.awaiting && branch.some((u) => u.id === line.awaiting!.unitId) ? line.awaiting : null;
    const at = aw ? placeIn(shown, STEP_OF[aw.station]) : null;
    if (!aw || !at) return { unit: root, color: rootColor(root.rootId), ...st, children };
    return {
      unit: root, color: rootColor(root.rootId), children, wait: aw.text, current: tr('worktree.awaiting'),
      steps: st.steps.map((s) => (s.station === at ? { ...s, status: 'current' as const, wait: true } : s)),
    };
  });
}
