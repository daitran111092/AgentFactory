import type { RocketOutcome } from '@af/shared';
import { PHASE_RANK, type StageState, type TaskStation } from './stage-script.ts';

export type Layer = 'clay' | 'rough' | 'final';
export type Scene =
  | { k: 'cloud'; since: string | null } | { k: 'project' } | { k: 'hologram' } | { k: 'planning' }
  | { k: 'split'; n: number } | { k: 'grid' }
  | { k: 'weld'; task: number; layer: Layer } | { k: 'polish'; task: number }
  | { k: 'review'; task: number } | { k: 'fix'; task: number } | { k: 'taskDone'; task: number }
  | { k: 'assemble'; n: number } | { k: 'assembled' }
  | { k: 'finalReview'; fix: boolean } | { k: 'finish' } | { k: 'ready'; outcome?: RocketOutcome };

const FIXED: Partial<Record<Scene['k'], number>> = { project: 6, split: 3, weld: 3, review: 3.5, fix: 3, taskDone: 1.5, finalReview: 4, finish: 5 };
/** Seconds a scene plays before the next; 0 = resting (it loops until the line moves). */
export function sceneDuration(s: Scene): number {
  if (s.k === 'assemble') return Math.min(10, 0.6 * s.n);
  return FIXED[s.k] ?? 0;
}

/** What a stage shows when nothing is queued (spec §6: the last scene loops while reality takes longer). */
export function restingScene(s: StageState): Scene {
  switch (s.phase) {
    case 'brainstorm': return { k: 'cloud', since: s.since };
    case 'hologram': return { k: 'hologram' };
    case 'planning': return { k: 'planning' };
    case 'build': {
      const t = s.tasks.find((x) => x.active && x.station !== 'done' && x.station !== 'queued') ?? s.tasks.find((x) => x.station === 'implement' || x.station === 'review' || x.station === 'fix');
      if (!t) return { k: 'grid' };
      return t.station === 'implement' ? { k: 'polish', task: t.i } : t.station === 'review' ? { k: 'review', task: t.i } : { k: 'fix', task: t.i };
    }
    case 'assembled': return { k: 'assembled' };
    case 'final': return { k: 'finalReview', fix: s.finalFix };
    case 'finish': return { k: 'finish' };
    case 'ready': return { k: 'ready', ...(s.outcome ? { outcome: s.outcome } : {}) };
  }
}

const WELDS = (i: number): Scene[] => (['clay', 'rough', 'final'] as const).map((layer) => ({ k: 'weld', task: i, layer }));
/**
 * Scenes one task goes through from `a` to `b` (queued → implement → review ⇄ fix → done), every skipped step
 * included. `roundsAdded`: fix rounds started since `a` (the ledger bumps the count when a round is dispatched).
 */
function taskScenes(i: number, a: TaskStation, b: TaskStation, roundsAdded: number): Scene[] {
  const out: Scene[] = [];
  if (b === 'queued' || a === 'done') return out;
  if (a === 'queued') out.push(...WELDS(i));
  if (b === 'implement') return out;
  let at: 'implement' | 'review' | 'fix' = a === 'queued' ? 'implement' : (a as 'implement' | 'review' | 'fix');
  const toReview = () => { out.push({ k: 'review', task: i }); at = 'review'; };
  const toFix = () => { if (at === 'implement') toReview(); out.push({ k: 'fix', task: i }); at = 'fix'; };
  for (let r = 0; r < roundsAdded; r++) { if (at === 'fix') toReview(); toFix(); }   // each new round: review → fix
  if (b === 'fix') { if (at !== 'fix') toFix(); return out; }
  if (b === 'review') { if (at !== 'review') toReview(); return out; }
  if (at !== 'review') toReview();                                                  // b === 'done'
  out.push({ k: 'taskDone', task: i });
  return out;
}

/** Everything that happened between two states of one stage, in order (spec §6). */
export function scenesBetween(prev: StageState, next: StageState): Scene[] {
  const pr = PHASE_RANK[prev.phase], nr = PHASE_RANK[next.phase];
  if (nr < pr) return [restingScene(next)];
  const out: Scene[] = [];
  if (pr < PHASE_RANK.hologram && nr >= PHASE_RANK.hologram) out.push({ k: 'project' });
  if (nr >= PHASE_RANK.build && next.n > 0 && !next.bounded && (pr < PHASE_RANK.build || next.n !== prev.n)) out.push({ k: 'split', n: next.n });
  if (nr >= PHASE_RANK.build && next.n > 0) {
    const before = new Map((pr >= PHASE_RANK.build ? prev.tasks : []).map((t) => [t.i, t]));   // by task number, even when n changed
    for (const t of next.tasks) {
      const p = before.get(t.i);
      // Skipping straight past build (e.g. to assembled) completes every task.
      const target: TaskStation = nr > PHASE_RANK.build ? 'done' : t.station;
      out.push(...taskScenes(t.i, p?.station ?? 'queued', target, Math.max(0, t.fixRounds - (p?.fixRounds ?? 0))));
    }
  }
  if (pr < PHASE_RANK.assembled && nr >= PHASE_RANK.assembled && !next.bounded) out.push({ k: 'assemble', n: next.n });
  if (pr < PHASE_RANK.final && nr >= PHASE_RANK.final) out.push({ k: 'finalReview', fix: false });
  else if (pr === PHASE_RANK.final && nr === PHASE_RANK.final && next.finalFix !== prev.finalFix) out.push({ k: 'finalReview', fix: next.finalFix });
  if (pr < PHASE_RANK.finish && nr >= PHASE_RANK.finish) out.push({ k: 'finish' });
  if (pr < PHASE_RANK.ready && nr >= PHASE_RANK.ready) out.push({ k: 'ready', ...(next.outcome ? { outcome: next.outcome } : {}) });
  return out.filter((s) => sceneDuration(s) > 0 || s === out.at(-1));
}

export interface Playing { scene: Scene; t: number; k: number; resting: boolean }

const TASK_STATION: Partial<Record<Scene['k'], TaskStation>> = { weld: 'implement', polish: 'implement', review: 'review', fix: 'fix', taskDone: 'review' };
/**
 * What the overlay shows for `st` (the state as of the scenes already played) once `scene` has started (`ended`
 * false) or finished. The line's present wins for everything not replayed: title, 👋, ❓, running, task titles.
 */
function reached(st: StageState, scene: Scene, latest: StageState, ended: boolean): StageState {
  const live = { title: latest.title, since: latest.since, wait: latest.wait, ask: latest.ask, running: latest.running };
  const tasks = (): StageState['tasks'] => latest.tasks.map((t) => {
    const p = st.tasks.find((x) => x.i === t.i);
    return { ...t, station: p?.station ?? 'queued', active: false, fixRounds: p?.fixRounds ?? 0 };
  });
  const at = (phase: StageState['phase'], over: Partial<StageState> = {}): StageState =>
    ({ ...st, ...live, phase, n: latest.n, bounded: latest.bounded, tasks: PHASE_RANK[phase] > PHASE_RANK.build ? latest.tasks : tasks(), ...over });
  switch (scene.k) {
    case 'project': return at('hologram');
    case 'split': return at('build');
    case 'weld': case 'polish': case 'review': case 'fix': case 'taskDone': {
      const station: TaskStation = scene.k === 'taskDone' && ended ? 'done' : TASK_STATION[scene.k]!;
      return at('build', { tasks: tasks().map((t) => (t.i === scene.task ? { ...t, station, active: station !== 'done' } : t)) });
    }
    case 'assemble': return at('assembled');
    case 'finalReview': return at('final', { finalFix: scene.fix });
    case 'finish': return at('finish');
    case 'ready': return at('ready', latest.outcome ? { outcome: latest.outcome } : {});
    default: return { ...st, ...live };
  }
}
const REST_LOOP = 4;

/** One stage's queue (spec §6): opens on the present, plays every later step in order, then rests on the latest state. */
export class StageQueue {
  private q: Scene[] = [];
  private t = 0;
  private latest: StageState;
  /** The state as of the scenes played so far (= latest once the queue is empty). */
  private played: StageState;
  private readonly still: boolean;
  constructor(initial: StageState, opts: { still?: boolean } = {}) { this.latest = this.played = initial; this.still = !!opts.still; }
  /** The line's present (the director draws from it, with its own replay memory). */
  get state(): StageState { return this.latest; }
  /** What the overlay shows (final review #5): the present once resting, else what has been played + the playing scene. */
  get shown(): StageState { return this.q.length ? reached(this.played, this.q[0], this.latest, false) : this.latest; }
  push(next: StageState): void {
    const add = this.still ? [] : scenesBetween(this.latest, next).filter((s) => sceneDuration(s) > 0);
    if (PHASE_RANK[next.phase] < PHASE_RANK[this.latest.phase]) { this.q = []; this.t = 0; }   // root reset: drop what was queued
    if (!this.q.length) this.played = this.latest;
    if (add.length && !this.q.length) this.t = 0;
    this.q.push(...add);
    this.latest = next;
  }
  tick(dt: number): void {
    this.t += dt;
    while (this.q.length && this.t >= sceneDuration(this.q[0])) {
      this.t -= sceneDuration(this.q[0]);
      this.played = reached(this.played, this.q.shift()!, this.latest, true);
    }
    if (!this.q.length) this.played = this.latest;
  }
  playing(): Playing {
    if (this.q.length) { const s = this.q[0]; return { scene: s, t: this.t, k: Math.min(1, this.t / sceneDuration(s)), resting: false }; }
    return { scene: restingScene(this.latest), t: this.t, k: (this.t % REST_LOOP) / REST_LOOP, resting: true };
  }
  lag(): number { return this.q.reduce((s, x, i) => s + sceneDuration(x) - (i === 0 ? this.t : 0), 0); }
  catchUp(): void { this.q = []; this.t = 0; this.played = this.latest; }
}
