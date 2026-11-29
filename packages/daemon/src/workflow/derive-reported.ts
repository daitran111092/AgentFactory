import { basename, dirname } from 'node:path';
import { t, type AppEvent, type LineStation, type LineUnit, type RocketOutcome } from '@af/shared';

/** Reported line (spec reported-line): the main agent's own reports, folded into pieces of work. */
export const STEPS = ['brainstorm', 'spec', 'plan', 'build', 'finish'] as const;
export type Step = (typeof STEPS)[number];
export type TaskState = 'queued' | 'implement' | 'review' | 'fix' | 'done';
export type Outcome = Exclude<RocketOutcome, 'done'>;
const OUTCOMES: Outcome[] = ['merged', 'pr', 'released', 'kept'];
const RANK: Record<Outcome, number> = { kept: 0, pr: 1, merged: 2, released: 3 };   // mirrors derive-line RANK
const TASK_STATES = ['implement', 'review', 'fix', 'done'] as const;
export interface ReportedTask { id: string; title: string; state: TaskState; fixRounds: number; since: string | null; note?: string }
export interface Work { key: string; title: string; step: Step; specs: string[]; plan?: string; tasks: ReportedTask[]; outcome?: Outcome; firstSeq: number; since: string }

type Input = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const OPEN = 'open one first with step {step, title, new:true}';
const tooLong = (v: unknown, n: number) => typeof v === 'string' && v.length > n;
/** A report's spec paths: one path or a list (a work that writes several specs, e.g. a plan split into slices). */
const specPaths = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);
const MAX_SPECS = 50;

/** Why a report is rejected given the works so far, else null. `isFile`: the path is an existing file. */
export function checkReport(works: Work[], tool: string, input: Input, isFile: (p: string) => boolean): string | null {
  const cur = works.at(-1);
  if (tool === 'step') {
    const step = input.step as Step;
    if (!STEPS.includes(step)) return `step must be one of ${STEPS.join(', ')}`;
    const fresh = input.new === true;
    if (fresh && !str(input.title)) return 'new:true needs a title';
    if (tooLong(input.title, 200)) return 'title is longer than 200 chars';
    if (!fresh && !cur) return `no open work: ${OPEN}`;
    if (!fresh && cur!.step === 'finish') {
      // A finished work only finishes again with a stronger outcome (PR merged, then released).
      const o = input.outcome as Outcome;
      if (step !== 'finish' || !OUTCOMES.includes(o)) return `work ${cur!.key} is finished; use step {…, new:true}`;
      if (RANK[o] <= RANK[cur!.outcome ?? 'kept']) return `work ${cur!.key} already finished as ${cur!.outcome}; only a stronger outcome (kept < pr < merged < released) updates it`;
    }
    if (!fresh && STEPS.indexOf(step) < STEPS.indexOf(cur!.step)) return `work ${cur!.key} is at ${cur!.step}; going back to ${step}? for a new piece of work use new:true`;
    const specs = specPaths(input.spec);
    if (specs.length > MAX_SPECS) return `spec lists at most ${MAX_SPECS} paths`;
    for (const [k, p] of [...specs.map((x) => ['spec', x] as const), ...(input.plan === undefined ? [] : [['plan', input.plan] as const])]) {
      if (typeof p !== 'string' || !p.startsWith('/') || !p.endsWith('.md') || !isFile(p)) return `${k} must be the absolute path of an existing .md file`;
    }
    if (step === 'spec' && !specs.length) return 'step spec needs spec:<absolute path> or spec:[<absolute path>, …]';
    if (step === 'finish' && !OUTCOMES.includes(input.outcome as Outcome)) return `step finish needs outcome: ${OUTCOMES.join(' | ')}`;
    return null;
  }
  if (tool !== 'tasks' && tool !== 'task') return `unknown report tool ${tool}`;
  if (!cur) return `no open work: ${OPEN}`;
  if (cur.step === 'finish') return `work ${cur.key} is finished; use step {…, new:true}`;
  if (tool === 'tasks') {
    const list = input.tasks;
    if (!Array.isArray(list) || list.length === 0 || list.length > 100) return 'tasks must list 1..100 tasks';
    const ids = new Set<string>();
    for (const t of list as Input[]) {
      const id = str(t?.id);
      if (!id || !str(t?.title)) return 'each task needs id and title';
      if (tooLong(t.title, 200)) return `task ${id} title is longer than 200 chars`;
      if (ids.has(id)) return `duplicate task id ${id}`;
      ids.add(id);
    }
    return null;
  }
  if (tooLong(input.note, 500)) return 'note is longer than 500 chars';
  if (!TASK_STATES.includes(input.state as (typeof TASK_STATES)[number])) return `state must be one of ${TASK_STATES.join(', ')}`;
  const id = str(input.id);
  if (!id || !cur.tasks.some((t) => t.id === id)) return `unknown task ${id ?? '?'}; declared: ${cur.tasks.map((t) => t.id).join(', ') || 'none (call tasks first)'}`;
  return null;
}

function apply(works: Work[], tool: string, input: Input, seq: number, at: string): void {
  if (tool === 'step') {
    if (input.new === true) works.push({ key: `W${works.length + 1}`, title: str(input.title)!, step: 'brainstorm', specs: [], tasks: [], firstSeq: seq, since: at });
    const w = works.at(-1)!;
    w.step = input.step as Step;
    if (str(input.title)) w.title = str(input.title)!;
    for (const p of specPaths(input.spec).map(str)) if (p && !w.specs.includes(p)) w.specs.push(p);
    if (str(input.plan)) w.plan = str(input.plan);
    if (w.step === 'finish') w.outcome = input.outcome as Outcome;
    return;
  }
  const w = works.at(-1)!;
  if (tool === 'tasks') {
    const old = new Map(w.tasks.map((t) => [t.id, t]));
    w.tasks = (input.tasks as Input[]).map((t) => {
      const id = str(t.id)!;
      return { ...(old.get(id) ?? { state: 'queued' as const, fixRounds: 0, since: null }), id, title: str(t.title)! };
    });
    return;
  }
  const t = w.tasks.find((x) => x.id === str(input.id))!;
  const state = input.state as TaskState;
  if (state === 'fix' && t.state !== 'fix') t.fixRounds++;
  if (state !== t.state) t.since = at;
  t.state = state;
  const note = str(input.note);
  if (note) t.note = note; else delete t.note;
}

/** The session's works, in report order. Stored reports were checked when made; one that fails today's rules is skipped. */
export function reduceReports(events: AppEvent[]): Work[] {
  const works: Work[] = [];
  for (const e of events) {
    if (e.t !== 'line.reported') continue;
    if (checkReport(works, e.tool, e.input, () => true) !== null) continue;
    apply(works, e.tool, e.input, e.seq, e.at);
  }
  return works;
}

/** One line the tools return, so the agent knows where it stands (also after a compaction). */
export function statusOf(works: Work[]): string {
  const w = works.at(-1);
  if (!w) return 'no work reported yet';
  const done = w.tasks.filter((t) => t.state === 'done').length;
  const live = w.tasks.filter((t) => t.state !== 'done' && t.state !== 'queued').map((t) => `${t.id} ${t.state}`);
  return [`${w.key} "${w.title}"`, w.step, ...(w.tasks.length ? [`${done}/${w.tasks.length} done`] : []), ...live, ...(w.outcome ? [w.outcome] : [])].join(' · ');
}

const h1 = (md: string | null | undefined): string | null => /^#\s+(.+?)\s*$/m.exec(md ?? '')?.[1] ?? null;
const GENERIC = /^(?:intent|functional-design|code-generation-plan|plan|spec|readme)$/i;
/** A spec/plan's title: its H1, else its basename; a generic AI-DLC name gets its unit folder (the one above plans/). */
const fileTitle = (p: string, md: string | null | undefined): string => {
  const h = h1(md)?.replace(/^Dossier Index\s+[—–-]\s+/i, '');   // v1 slice dossiers: "Dossier Index — SLICE-001: …"
  if (h) return h;
  const name = basename(p, '.md');
  if (!GENERIC.test(name)) return name;
  const dir = dirname(p);
  return `${basename(basename(dir) === 'plans' ? dirname(dir) : dir)}/${name}`;
};
const STATION: Record<TaskState, LineStation> = { queued: 'queued', implement: 'implement', review: 'review', fix: 'fix', done: 'assemble' };
const at = (station: LineStation, state: LineUnit['state']) => ({ station, state });

/**
 * Line units of the reported works (spec reported-line §4), each with a sort seq inside its work's first report.
 * `files`: spec/plan contents for titles (H1, else the file's basename). States that mean "main is on it" wait while main is idle.
 */
export function reportedUnits(works: Work[], files: Record<string, string | null>, mainRunning: boolean): { unit: LineUnit; seq: number }[] {
  const out: { unit: LineUnit; seq: number }[] = [];
  for (const w of works) {
    // Only the newest work is on the line; an earlier unfinished one (superseded by new:true) waits.
    const newest = w === works.at(-1);
    const live = mainRunning && newest ? 'active' as const : 'waiting' as const;
    const seq = (n: number) => w.firstSeq + n / 1000;
    const ideaId = `idea:${w.key}`;
    const planning = w.step === 'plan' && !w.plan;
    const ideaWorks = w.step === 'brainstorm' || (planning && !w.specs.length);
    out.push({ seq: seq(0), unit: { id: ideaId, kind: 'idea', title: w.title, parentId: null, rootId: ideaId, since: w.since,
      ...at(planning && !w.specs.length ? 'plan' : 'brainstorm', ideaWorks ? live : 'done') } });
    let parent = ideaId;
    // Several specs are siblings under the idea; the first keeps spec:<work> and carries the plan.
    w.specs.forEach((p, n) => out.push({ seq: seq(1 + n / 1000), unit: { id: n ? `spec:${w.key}:${n + 1}` : `spec:${w.key}`, kind: 'spec', title: fileTitle(p, files[p]),
      parentId: ideaId, rootId: ideaId, path: p, since: null, ...(planning ? at('plan', live) : at('spec', w.step === 'spec' ? 'waiting' : 'done')) } }));
    if (w.specs.length) parent = `spec:${w.key}`;
    const doneCount = w.tasks.filter((t) => t.state === 'done').length;
    let planTitle: string | null = null;
    if (w.plan) {
      const id = `plan:${w.key}`;
      planTitle = fileTitle(w.plan, files[w.plan]);
      out.push({ seq: seq(2), unit: { id, kind: 'plan', title: planTitle, parentId: parent, rootId: ideaId, path: w.plan, since: null,
        ...(w.tasks.length ? { ...at('planned', 'done'), total: w.tasks.length, doneCount } : at('planned', w.step === 'plan' ? 'waiting' : 'done')) } });
      parent = id;
    }
    const tasks: ReportedTask[] = w.tasks.length || w.step !== 'build' ? w.tasks
      : [{ id: 'build', title: w.title, state: 'implement', fixRounds: 0, since: null }];
    tasks.forEach((t, n) => out.push({ seq: seq(3 + n / 1000), unit: { id: `task:${w.key}:${t.id}`, kind: 'task', tag: t.id, title: t.title, parentId: parent, rootId: ideaId,
      since: t.since, ...at(STATION[t.state], t.state === 'done' ? 'done' : t.state === 'queued' || !newest ? 'waiting' : 'active'),
      ...(t.fixRounds ? { fixRounds: t.fixRounds } : {}), ...(t.note ? { lines: [t.note] } : {}) } }));
    const allDone = w.tasks.length > 0 && doneCount === w.tasks.length;
    if (w.step === 'finish' || (allDone && w.step === 'build')) {
      out.push({ seq: seq(4), unit: { id: `rocket:${w.key}`, kind: 'rocket', title: planTitle ?? w.title, parentId: parent, rootId: ideaId, since: null,
        ...(w.tasks.length ? { total: w.tasks.length, doneCount } : {}),
        ...(w.step === 'finish' ? { ...at('delivered', 'done'), outcome: w.outcome } : at('final', live)) } });
    }
  }
  return out;
}

const SKILL_STEP: [RegExp, string][] = [[/brainstorming$/, 'Brainstorm'], [/writing-plans$/, 'Plan'], [/(?:subagent-driven-development|executing-plans)$/, 'Build']];
/** Report mode only: main invoked a lifecycle skill and reported nothing since, for 2 minutes. The daemon never guesses the step. */
export function reportWarning(events: AppEvent[], now: string): string | null {
  let last = -1;
  for (const e of events) if (e.t === 'line.reported') last = e.seq;
  for (let n = events.length - 1; n >= 0 && events[n].seq > last; n--) {
    const e = events[n];
    if (e.t !== 'tool.called' || e.name !== 'Skill' || e.agentRef !== 'main') continue;
    const hit = SKILL_STEP.find(([re]) => re.test(String((e.input as Input).skill ?? '')));
    if (hit && Date.parse(now) - Date.parse(e.at) >= 120_000) return t('line.agentNotReported', { step: hit[1]! });
  }
  return null;
}
