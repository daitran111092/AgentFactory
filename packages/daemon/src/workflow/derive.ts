import { t, agentKey, applyAgentEvent, roleOf, type AgentMap, type AppEvent, type WorkflowDTO, type WorkflowFinal, type WorkflowStation, type WorkflowTask } from '@af/shared';

/** Everything deriveWorkflow reads — file contents are passed in so this stays pure (spec §4.2). */
export interface DeriveInput {
  sessionId: string; ledgerDir: string; planPath: string | null;
  planMd: string | null; ledgerMd: string | null; events: AppEvent[]; now: string;
}

/** `## Task N: …` through `#### Task N: …` (writing-plans emits either level); a `#` title is never a task. */
const PLAN_TASK = /^#{2,4}\s+Task\s+(\d+)\s*[:.—–-]\s*(.+?)\s*$/gm;
const LEDGER_TASK = /^\s*(?:[-*]\s+)?(?:\*\*)?Task\s+(\d+)\s*:?(?:\*\*)?\s*:?\s*(.*)$/;
const FINAL_LINE = /^\s*(?:[-*]\s+)?(?:\*\*)?Final\b/i;
const TASK_REF = /\bTask\s+(\d+)\b/i;
const START = /\btask-start\s+\S+\s+(\d+)\b/;
const DONE = /\btask-done\s+\S+\s+(\d+)\b/;

/** Station a single ledger line puts its task in, or null for lines that say nothing about it. */
export function classifyTaskLine(content: string): WorkflowStation | null {
  const c = content.toLowerCase();
  // "b: complete (...)" — SDD ledgers split a task into subparts a/b/c; each subpart's own
  // "complete" line must count as done for the parent task, otherwise the trailing "review clean"
  // in the same line downgrades the station back to review and the task never lands as done.
  if (/^(?:[a-z]:\s*)?complete\b/.test(c)) return 'done';
  // "minor (deferred)", "minor (deferred → Task 14 …)", "minor: …": notes, never a move (they may mention a review).
  if (/^minor\b|minor \(deferred\b|^⚠|\bruling\b/.test(c)) return null;
  if (/fix round \d+\s*(?:\/\d+\s*)?dispatched|needs fixes/.test(c)) return 'fix';
  if (/fix round \d+\s*\/\s*\d+/.test(c)) return 'review';
  if (/\breview|\bimplementer done/.test(c)) return 'review';
  if (/dispatch|task-start|in progress|started|run by (?:the )?controller|controller ran/.test(c)) return 'implement';
  return null;
}

function classifyFinal(line: string): WorkflowFinal | null {
  const c = line.toLowerCase();
  if (/minor \(deferred\)|\bruling\b/.test(c)) return null;
  if (/\bfixed\b|fix pass|needs fixes|fix round \d+ dispatched|fix dispatched/.test(c)) return 'fix';
  if (/\bclean\b|\bcomplete\b|\bdone\b|\bapproved\b/.test(c)) return 'done';
  return 'review';
}

const blankTask = (n: number, title = `Task ${n}`): WorkflowTask =>
  ({ n, title, station: 'queued', fixRounds: 0, deferredMinors: 0, active: false, since: null, lines: [] });

export function deriveWorkflow(i: DeriveInput): WorkflowDTO {
  const tasks = new Map<number, WorkflowTask>();
  const task = (n: number) => { let t = tasks.get(n); if (!t) tasks.set(n, (t = blankTask(n))); return t; };
  for (const m of (i.planMd ?? '').matchAll(PLAN_TASK)) tasks.set(Number(m[1]), blankTask(Number(m[1]), m[2]));

  const ledgerLines = (i.ledgerMd ?? '').split('\n');
  const recent: string[] = [];
  let final: WorkflowFinal = 'none';
  let ledgerSubagent = false;
  for (const raw of ledgerLines) {
    const line = raw.trim();
    const m = LEDGER_TASK.exec(line);
    if (m) {
      const t = task(Number(m[1]));
      const content = m[2].trim();
      t.lines.push(content);
      const s = classifyTaskLine(content);
      // Done is sticky: later notes don't pull a task back, only a fix reopens it.
      if (s && (t.station !== 'done' || s === 'fix')) t.station = s;
      const fr = /fix round (\d+)/i.exec(content);
      if (fr) t.fixRounds = Math.max(t.fixRounds, Number(fr[1]));
      if (/minor \(deferred\)/i.test(content)) t.deferredMinors++;
      if (/dispatched implementer|implementer dispatched/i.test(content)) ledgerSubagent = true;
      recent.push(line.slice(0, 200));
    } else if (FINAL_LINE.test(line)) {
      const f = classifyFinal(line);
      if (f) final = f;
      recent.push(line.slice(0, 200));
    }
  }

  // Live overlay: running subagents and inline task-start calls (spec §4.2 step 4).
  let agents: AgentMap = {};
  const spawnedAt = new Map<string, string>();
  const handedBack = new Set<string>(); // agent.finished: it reported back (a suspended session's agents never did)
  const started = new Map<number, string>();
  for (const e of i.events) {
    agents = applyAgentEvent(agents, e);
    if (e.t === 'agent.spawned') spawnedAt.set(e.agentRef, e.at);
    if (e.t === 'agent.finished') handedBack.add(e.agentRef);
    if (e.t === 'tool.called' && e.name === 'Bash' && typeof e.input.command === 'string') {
      const cmd = e.input.command;
      const d = DONE.exec(cmd);
      if (d) started.delete(Number(d[1]));
      const s = START.exec(cmd);
      if (s) started.set(Number(s[1]), e.at);
    }
  }
  let finalActive = false;
  let subagentMode = ledgerSubagent;
  for (const a of Object.values(agents)) {
    if (a.sessionId !== i.sessionId || a.ref === 'main') continue;
    const role = roleOf(a);
    if (role === 'Implementer' || role === 'Reviewer') subagentMode = true;
    if (a.status !== 'running') {
      // An implementer / fixer that handed back: its task waits for review, not back in the queue.
      const n = TASK_REF.exec(a.description)?.[1];
      const t = n && handedBack.has(a.ref) && (role === 'Implementer' || role === 'Fixer') ? task(Number(n)) : null;
      if (t && (t.station === 'queued' || t.station === 'implement' || t.station === 'fix')) t.station = 'review';
      continue;
    }
    if (/\bfinal\b/i.test(a.description) && !TASK_REF.test(a.description)) {
      // "Final whole-branch review" starts with "Final", so roleOf can't tell — read the description.
      if (/\bfix/i.test(a.description)) { final = 'fix'; finalActive = true; }
      else if (/review/i.test(a.description)) { final = 'review'; finalActive = true; }
      continue;
    }
    const m = TASK_REF.exec(a.description);
    if (!m) continue;
    const t = task(Number(m[1]));
    if (t.station === 'done') continue; // the ledger's "complete" wins over a straggling agent
    const station: WorkflowStation | null =
      role === 'Implementer' ? (t.station === 'fix' || /\bfix\b/i.test(a.description) ? 'fix' : 'implement')
        : role === 'Reviewer' || role === 'Verifier' ? 'review'
          : role === 'Fixer' ? 'fix' : null;
    if (!station) continue;
    t.station = station;
    t.active = true;
    t.since = spawnedAt.get(a.ref) ?? null;
  }
  const mainRunning = agents[agentKey(i.sessionId, 'main')]?.status === 'running';
  for (const [n, at] of started) {
    const t = task(n);
    if (t.station === 'done') continue;
    if (t.station === 'queued') t.station = 'implement';
    if (mainRunning && t.station === 'implement') { t.active = true; t.since = at; }
  }

  const title = /^#\s+(.+?)\s*$/m.exec(i.planMd ?? '')?.[1] ?? i.ledgerDir.split('/').filter(Boolean).pop() ?? 'workflow';
  return {
    sessionId: i.sessionId, planPath: i.planPath, ledgerDir: i.ledgerDir, title,
    mode: subagentMode ? 'subagent' : 'inline',
    tasks: [...tasks.values()].sort((a, b) => a.n - b.n),
    final, finalActive, recent: recent.slice(-3), complete: false,
    warning: i.ledgerMd === null ? t('line.ledgerUnreadable') : i.planMd === null ? t('line.planUnreadable') : null,
    updatedAt: i.now,
  };
}
