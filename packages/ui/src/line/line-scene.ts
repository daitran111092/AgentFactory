import { t, type AgentRef } from '@af/shared';
import type { LineStation, LineUnit, LineWorker, SessionLineDTO } from '@af/shared';
import type { Baton, Belt, PhaseBand, Scene, SceneNode, Tone, UnitShape } from './types.ts';
import { CI_VIEW, ciSublabel, elapsed, worstPr } from './ci.ts';

/** World x of each machine on the main belt (y = 0); the fixer sits on the loop below (spec session-line §6). */
export const LX = { brainstorm: 0, plan: 520, cut: 860, impl: 1240, review: 1620, fixX: 1430, fixY: 240, assemble: 1960, final: 2280, finish: 2600, dock: 2980 };
export const ROOT_COLORS = ['#94a3b8', '#C084FC', '#60A5FA', '#F472B6', '#34D399', '#FBBF24'];
export const rootColor = (rootId: string): string => {
  const k = rootId.slice(rootId.indexOf(':') + 1);
  const n = rootId.startsWith('idea:') && /^\d+$/.test(k) ? Number(k) : Math.abs([...rootId].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 0));
  return ROOT_COLORS[n % ROOT_COLORS.length];
};

const MACH_W = 150, MACH_H = 120, UNIT = 34, STEP = 44, QUEUE_MAX = 6, DOCK_COLS = 4, DOCK_STEP = 70;
const SHAPE: Record<LineUnit['kind'], UnitShape> = { idea: 'circle', spec: 'square', plan: 'hex', task: 'diamond', rocket: 'rocket' };
const TONE: Record<LineUnit['state'], Tone> = { active: 'run', waiting: 'idle', done: 'done' };
const OUTCOME_TAG = { released: 'REL', merged: 'MRG', pr: 'PR', kept: 'KEEP', done: 'DONE' } as const;
const MACHINES: { key: string; x: number; y: number; label: string; stations: LineStation[] }[] = [
  { key: 'brainstorm', x: LX.brainstorm, y: 0, label: 'BRAINSTORM', stations: ['brainstorm', 'spec'] },
  { key: 'plan', x: LX.plan, y: 0, label: 'PLAN', stations: ['plan', 'planned'] },
  { key: 'cut', x: LX.cut, y: 0, label: '✂ SPLITTER', stations: [] },
  { key: 'implement', x: LX.impl, y: 0, label: 'IMPLEMENTER', stations: ['queued', 'implement'] },
  { key: 'review', x: LX.review, y: 0, label: 'REVIEWER', stations: ['review'] },
  { key: 'fix', x: LX.fixX, y: LX.fixY, label: 'FIXER', stations: ['fix'] },
  { key: 'assemble', x: LX.assemble, y: 0, label: '🔧 ASSEMBLER', stations: ['assemble'] },
  { key: 'final', x: LX.final, y: 0, label: 'FINAL REVIEW', stations: ['final'] },
  { key: 'finish', x: LX.finish, y: 0, label: 'FINISH', stations: ['finish', 'delivered'] },
];

export { elapsed } from './ci.ts';

const short = (s: string, n = 20): string => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);
/** Assembler sublabel: how many plans are waiting for their tasks; idle like the other machines when none. */
const assemblingLabel = (l: SessionLineDTO): string => {
  const n = l.units.filter((p) => p.kind === 'plan' && p.total !== undefined && (p.doneCount ?? 0) < (p.total ?? 0)).length;
  return n ? t('line.subAssembling', { n }) : t('line.subIdle');
};
const isBoundedTask = (u: LineUnit) => u.kind === 'task' && u.id.startsWith('task:idea:');
/** Ledger plan task number (`task:<plan path>#<n>`); null for tracked / bounded / backlog units. */
const planTaskNo = (u: LineUnit): string | null =>
  u.kind === 'task' ? /^task:(?!todo:|task:|idea:).+#(\d+)$/.exec(u.id)?.[1] ?? null : null;
const isTrackedTask = (u: LineUnit) => u.kind === 'task' && /^task:(?:todo|task):/.test(u.id);
const isBacklog = (u: LineUnit) => u.id.startsWith('bl:');
/** Reported-line task id (`task:W<n>:<id>` → `<id>`). */
const reportedId = (u: LineUnit): string | null => /^task:W\d+:(.+)$/.exec(u.id)?.[1] ?? null;
/** ≥2 active units at one machine (spec parallel-tasks §6): "Task 3, 5 · 2 song song · 5m" (the earliest start), or their tags / ids. */
function parallelLabel(units: LineUnit[], now: number): string {
  const nos = units.map(planTaskNo);
  const names = nos.every((n) => n !== null) ? `Task ${nos.join(', ')}`
    : units.map((u) => u.tag ?? reportedId(u) ?? short(u.title, 12)).join(', ');
  const since = units.map((u) => u.since).filter((s): s is string => !!s).sort()[0] ?? null;
  return `${names} · ${t('line.subParallel', { n: units.length })} · ${elapsed(since, now)}`.replace(/ · $/, '');
}

const isRunning = (w: LineWorker) => w.active !== false;
/**
 * Rockets in the dock: delivered, minus a consumed root (a Done backlog item whose own children carry the line). Tracked
 * todos under a rocket ride with it: they don't consume it.
 */
const deliveredOf = (units: LineUnit[]) => units.filter((u) => u.kind === 'rocket' && u.station === 'delivered'
  && !units.some((c) => c.parentId === u.id && !isTrackedTask(c)));

export function lineCounts(l: SessionLineDTO) {
  // The running coordinator counts only when nothing else is running.
  const others = l.units.filter((u) => u.state === 'active').length + l.workers.filter((w) => w.ref !== 'main' && isRunning(w)).length;
  const mainOn = l.workers.some((w) => w.ref === 'main' && isRunning(w));
  return {
    ideas: l.units.filter((u) => u.kind === 'idea' && u.id !== 'idea:0' && !isBacklog(u)).length,
    rockets: deliveredOf(l.units).length,
    active: others || (mainOn ? 1 : 0),
  };
}

/** Sidebar chip (spec session-line §6). */
export function lineChip(l: SessionLineDTO): { text: string; tone: 'run' | 'done' | 'idle' | 'wait' } | null {
  // Handed back for your approval: that is what the row has to say (the purple review dot is the row's own).
  if (l.awaiting) return { text: t('line.chipApprove'), tone: 'wait' };   // the row's waving 👋 sits by the title
  const running = l.units.some((u) => u.state === 'active') || l.workers.some(isRunning);
  // Backlog items are the project's queue, not this session's work in progress.
  const units = l.units.filter((u) => !isBacklog(u));
  const open = units.filter((u) => u.state !== 'done');
  const building = units.filter((u) => u.kind === 'plan')
    .filter((p) => units.some((t) => t.parentId === p.id && t.kind === 'task' && t.state !== 'done')).at(-1);
  const tone = running ? 'run' : open.length === 0 && units.some((u) => u.kind === 'rocket') ? 'done' : 'idle';
  if (building) {
    const tasks = units.filter((t) => t.parentId === building.id && t.kind === 'task');
    return { text: `⚙ ${tasks.filter((t) => t.state === 'done').length}/${tasks.length}`, tone };
  }
  const u = open.at(-1);
  if (u) {
    const text = u.kind === 'idea' ? '💡 Brainstorm' : u.kind === 'spec' ? (u.station === 'plan' ? '📋 Plan' : '📄 Spec') : u.kind === 'plan' ? '📋 Plan'
      : isBoundedTask(u) ? '⚙ Build' : u.kind === 'rocket' && u.station === 'final' ? '🔍 Final' : u.kind === 'rocket' ? '🏁 Finish' : '⚙ Build';
    return { text, tone };
  }
  // Nothing open: delivered (rockets need no chip) or plain talk: no chip.
  return units.length ? null : { text: '💡 Brainstorm', tone };
}

const base = (o: Partial<SceneNode> & Pick<SceneNode, 'id' | 'kind' | 'key' | 'x' | 'y' | 'w' | 'h'>): SceneNode => ({
  label: '', sublabel: '', tone: 'idle', phase: null, shape: null, badge: 0, ask: null, target: null, select: null,
  parentId: null, running: false, strip: null, icon: null, ...o,
});

type Pt = [number, number];
/**
 * How a unit rides from one spot to another (station change tweens): down onto the main belt, along it, up to the
 * next machine's row; to or from the fixer it goes round the loop belt below.
 */
export function beltRoute([ax, ay]: Pt, [bx, by]: Pt): Pt[] {
  const fa = ay > 0, fb = by > 0; // the fixer's row sits below the main belt
  if (fb && !fa) return [[ax, ay], [ax, 0], [ax, LX.fixY], [bx, LX.fixY], [bx, by]];
  if (fa && !fb) return [[ax, ay], [ax, LX.fixY], [bx, LX.fixY], [bx, 0], [bx, by]];
  return [[ax, ay], [ax, 0], [bx, 0], [bx, by]];
}

/** Where a unit that left the line rides before vanishing: a finished task goes into the assembler; others just go. */
export function lineExit(n: SceneNode): Pt | null {
  return n.key.startsWith('task:') ? [LX.assemble, -110] : null;
}

export function buildLineScene(l: SessionLineDTO, now: number): Scene {
  const nodes: SceneNode[] = [];
  const anyActive = l.units.some((u) => u.state === 'active') || l.workers.some(isRunning);
  const unitNode = (u: LineUnit, x: number, y: number, size = UNIT): SceneNode => {
    const ci = u.kind === 'rocket' ? worstPr(u.prs) : null;
    const view = ci ? CI_VIEW[ci.ci] : null;
    return base({
      id: `unit:${u.id}`, kind: 'unit', key: u.id, x, y, w: size, h: size,
      label: u.title,
      sublabel: ci ? ciSublabel(ci, now) : u.kind === 'rocket' && u.outcome ? u.outcome : u.state === 'active' ? t('line.subRunning') : u.state === 'done' ? t('line.subDone') : t('line.subWaiting'),
      tone: view ? view.tone : TONE[u.state], shape: SHAPE[u.kind], fill: rootColor(u.rootId),
      tag: view ? view.tag : u.tag ?? (planTaskNo(u) ? `T${planTaskNo(u)}` : u.kind === 'rocket' && u.outcome ? OUTCOME_TAG[u.outcome] : undefined),
      fixes: u.fixRounds || undefined, select: { kind: 'unit', sessionId: l.sessionId, id: u.id },
      running: ci ? ci.ci === 'pending' : u.state === 'active',
      ...(l.awaiting?.unitId === u.id ? { wait: l.awaiting.text } : {}),
    });
  };
  const at = (...st: LineStation[]) => l.units.filter((u) => st.includes(u.station) && (u.state !== 'done' || (u.kind === 'rocket')));
  const row = (list: LineUnit[], mx: number, my: number) =>
    list.forEach((u, j) => nodes.push(unitNode(u, mx + (j - (list.length - 1) / 2) * STEP, my - 110)));
  const belt = (list: LineUnit[], x0: number, key: string, max = QUEUE_MAX, step = 40) => {
    const shown = list.length > max ? list.slice(0, max - 1) : list;
    shown.forEach((u, i) => nodes.push(unitNode(u, x0 + i * step, 0, 28)));
    if (list.length > max) nodes.push(base({ id: `unit:more-${key}`, kind: 'unit', key: `more-${key}`, x: x0 + (max - 1) * step, y: 0, w: 28, h: 28,
      label: t('line.subMore', { n: list.length - shown.length }), shape: 'circle', tag: `+${list.length - shown.length}` }));
  };

  // Machines: tone/badge from the units and asks at their stations.
  const queuedN = l.units.filter((u) => u.station === 'queued' && u.state !== 'done').length;
  const building = l.units.find((p) => p.kind === 'plan' && p.total !== undefined && (p.doneCount ?? 0) < (p.total ?? 0));
  const busy: { m: (typeof MACHINES)[number]; wait: boolean }[] = [];
  for (const m of MACHINES) {
    const here = l.units.filter((u) => m.stations.includes(u.station) && u.state !== 'done');
    const active = here.find((u) => u.state === 'active');
    const running = here.filter((u) => u.state === 'active');
    // Subagents aren't drawn; a running one still animates the machine at its station. The splitter has no station of
    // its own: a queue waiting behind it is not work, it only counts it.
    const working = !!active || l.workers.some((w) => w.ref !== 'main' && isRunning(w) && m.stations.includes(w.station));
    const asks = l.asks.filter((a) => m.stations.includes(a.station)).reduce((s, a) => s + a.count, 0);
    // 👋 the session handed control back here and waits for your go (a ❓ question, when there is one, wins).
    const wait = !asks && l.awaiting && m.stations.includes(l.awaiting.station) ? l.awaiting.text : undefined;
    const sub = running.length >= 2 ? parallelLabel(running, now) : active ? (planTaskNo(active)
      ? `Task ${planTaskNo(active)} · ${short(active.title)} · ${elapsed(active.since, now)}`.replace(/ · $/, '')
      : isTrackedTask(active) ? `${active.tag ?? short(active.title)} · ${elapsed(active.since, now)}`.replace(/ · $/, '')
        : short(active.title, isBacklog(active) ? 20 : 28)) : wait ? t('line.subAwaiting') : m.key === 'assemble'
      ? assemblingLabel(l) : m.key === 'cut' && queuedN ? t('line.subQueued', { n: queuedN }) : t('line.subIdle');
    if (working || wait) busy.push({ m, wait: !working });
    nodes.push(base({ id: `machine:ln-${m.key}`, kind: 'machine', key: `ln-${m.key}`, x: m.x, y: m.y, w: m.key === 'fix' ? MACH_W - 20 : MACH_W, h: m.key === 'fix' ? MACH_H - 20 : MACH_H,
      label: m.label, sublabel: sub, tone: asks ? 'ask' : wait ? 'wait' : working ? (m.key === 'fix' ? 'ask' : 'run') : 'idle', running: working, badge: asks,
      ...(wait ? { wait } : {}), ...(m.key === 'assemble' && building ? { progress: (building.doneCount ?? 0) / building.total! } : {}) }));
  }

  // Units.
  row(at('brainstorm').filter((u) => u.kind === 'idea'), LX.brainstorm, 0);
  belt(at('spec'), LX.brainstorm + 150, 'spec', 4);
  row(at('plan'), LX.plan, 0);
  belt(at('planned'), LX.plan + 130, 'planned', 4);
  belt(at('queued'), LX.cut + 100, 'queued', QUEUE_MAX, 38);
  row(at('implement'), LX.impl, 0);
  row(at('review'), LX.review, 0);
  row(at('fix'), LX.fixX, LX.fixY);
  row(at('final'), LX.final, 0);
  row(at('finish'), LX.finish, 0);
  // Assemble cells: one per plan still being built.
  l.units.filter((p) => p.kind === 'plan' && p.total !== undefined && (p.doneCount ?? 0) < (p.total ?? 0)).forEach((p, j) => {
    nodes.push(base({ id: `box:assemble-${p.id}`, kind: 'box', key: `assemble-${p.id}`, x: LX.assemble, y: -130 - j * 66, w: 220, h: 56,
      label: `${p.doneCount ?? 0}/${p.total}`, sublabel: short(p.title, 26), tone: 'run', select: { kind: 'unit', sessionId: l.sessionId, id: p.id } }));
  });
  // Dock.
  const delivered = deliveredOf(l.units);
  const rows = Math.max(1, Math.ceil(delivered.length / DOCK_COLS));
  const dockH = Math.max(300, rows * DOCK_STEP + 160);
  nodes.push(base({ id: 'dock:line-dock', kind: 'dock', key: 'line-dock', x: LX.dock, y: 0, w: 320, h: dockH, label: '🚀 READY TO LAUNCH', sublabel: `${delivered.length} rocket`,
    tone: delivered.length ? 'done' : 'idle' }));
  delivered.forEach((u, i) => nodes.push({ ...unitNode(u,
    LX.dock - ((DOCK_COLS - 1) * DOCK_STEP) / 2 + (i % DOCK_COLS) * DOCK_STEP, -dockH / 2 + 110 + Math.floor(i / DOCK_COLS) * DOCK_STEP, 52), docked: true }));
  // The coordinator sits centred on top of the whole line, not at a station.
  const coordinator = l.workers.find((w) => w.ref === 'main');
  const bx = -150, bw = LX.dock + 370;
  const y0 = -Math.max(260, dockH / 2 + 30), y1 = Math.max(360, dockH / 2 + 30);
  const batons: Baton[] = [];
  // Machine-sized, its name and status below it clear of the band titles.
  const cy = y0 - 140 - MACH_H / 2;
  if (coordinator) {
    const on = isRunning(coordinator);
    // The baton: to the machine at work; 👋 waiting ⇒ violet, to that machine. Thinking on its own (e.g. a follow-up
    // after everything shipped) it hands nothing out.
    const target = busy.find((b) => !b.wait)?.m;
    const waiting = !target && l.awaiting ? busy.find((b) => b.wait)?.m : undefined;
    const to = target ?? waiting;
    if (to) batons.push({ from: [bx + bw / 2, cy + MACH_H / 2], to: [to.x, to.y - 110 - 30], tone: target ? 'run' : 'wait' });
    nodes.push(base({ id: 'agent:worker-main', kind: 'agent', key: 'worker-main', x: bx + bw / 2, y: cy, w: MACH_W, h: MACH_H,
      label: 'ORCHESTRATION', sublabel: short(coordinator.description, 24), tone: on ? 'run' : l.awaiting ? 'wait' : 'idle', running: on,
      select: { kind: 'agent', sessionId: l.sessionId, ref: 'main' as AgentRef } }));
  }
  const fixing = l.units.some((u) => u.station === 'fix' && u.state !== 'done');
  const belts: Belt[] = [
    { points: [[LX.brainstorm + MACH_W / 2, 0], [LX.dock - 160, 0]], tone: anyActive ? 'run' : 'idle', width: 34 },
    { points: [[LX.review, MACH_H / 2], [LX.review, LX.fixY], [LX.fixX + MACH_W / 2, LX.fixY]], tone: fixing ? 'ask' : 'idle', width: 24 },
    { points: [[LX.fixX - MACH_W / 2, LX.fixY], [LX.impl, LX.fixY], [LX.impl, MACH_H / 2]], tone: fixing ? 'ask' : 'idle', width: 24 },
  ];
  const bands: PhaseBand[] = [
    { phase: 'ln-idea', label: t('line.bandIdea'), x0: -130, x1: LX.plan - 150, y0, y1 },
    { phase: 'ln-plan', label: t('line.bandPlan'), x0: LX.plan - 140, x1: LX.cut - 60, y0, y1 },
    { phase: 'ln-build', label: '🤖 Build', x0: LX.cut - 50, x1: LX.fixX + 85, y0, y1 },
    { phase: 'ln-check', label: t('line.bandCheck'), x0: LX.fixX + 95, x1: LX.final + 140, y0, y1 },
    { phase: 'ln-ship', label: '🚀 Launch', x0: LX.final + 150, x1: LX.dock + 200, y0, y1 },
  ];
  const top = coordinator ? cy - MACH_H / 2 - 20 : y0 - 20;
  return { tier: 4, focus: {}, nodes, belts, bands, bounds: { x: bx, y: top, w: bw, h: y1 + 20 - top }, empty: null, assign: null, animated: anyActive || !!l.awaiting, batons };
}
