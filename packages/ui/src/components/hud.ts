import type { AgentRef, EffortLevel } from '@af/shared';
import { COMPACTED_DIVIDER, type ChatItem } from '../state/reduce.ts';

/** HUD derivations (spec docs/specs/2026-11-30-hud.md) — pure, so HudBar stays a thin view. */

type ToolItem = Extract<ChatItem, { kind: 'tool' }>;
type AgentItem = Extract<ChatItem, { kind: 'agent' }>;
type TurnItem = Extract<ChatItem, { kind: 'turn' }>;

// ── Formatting ───────────────────────────────────────────────────────────────

const EFFORT_SYMBOL: Record<EffortLevel, string> = { low: '○', medium: '◔', high: '◑', xhigh: '◕', max: '●' };
export const effortSymbol = (e: EffortLevel | null | undefined): string | null => (e ? EFFORT_SYMBOL[e] ?? null : null);

/** `claude-opus-5-5` → `Opus 5.5`, `claude-sonnet-4-5-20250929[1m]` → `Sonnet 4.5 1M`; anything else as is. */
export function prettyModel(model: string): string {
  const oneM = /\[1m\]$/i.test(model);
  const m = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[1m\])?$/i.exec(model);
  if (!m) return model;
  const name = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1).toLowerCase();
  return `${name} ${m[2]}${m[3] ? `.${m[3]}` : ''}${oneM ? ' 1M' : ''}`;
}

/** 1.2M · 45k · 812 */
export function fmtTok(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(Math.round(n));
}

/** ≥ $1: 2 dp · ≥ $0.10: 3 dp · else 4 dp. */
export function fmtUsd(usd: number): string {
  return `$${usd.toFixed(usd >= 1 ? 2 : usd >= 0.1 ? 3 : 4)}`;
}

/** Session age: `<1m`, `12m`, `1h 5m`. */
export function fmtDuration(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return '<1m';
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** Time until a reset, rounded up to the minute: `7m`, `2h 10m`, `3d 4h`. */
export function fmtResetIn(ms: number): string {
  const totalMin = Math.max(1, Math.ceil(ms / 60_000));
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  if (h < 24) return `${h}h ${totalMin % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** Countdown `m:ss`. */
export function fmtCountdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Agent elapsed: `<1s`, `42s`, `2m 15s`, `1h 3m`. */
export function fmtElapsed(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  if (s < 1) return '<1s';
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

export type Level = 'ok' | 'warn' | 'bad';
/** Rate-limit colour: < 75 % ok, ≥ 75 % warn, ≥ 90 % bad. */
export const quotaLevel = (pct: number): Level => (pct >= 90 ? 'bad' : pct >= 75 ? 'warn' : 'ok');

// ── Session totals ───────────────────────────────────────────────────────────

export interface SessionTokens { input: number; output: number; cache: number; total: number }
export function sessionTokens(items: readonly ChatItem[]): SessionTokens {
  let input = 0, output = 0, cache = 0;
  for (const it of items) {
    if (it.kind !== 'turn') continue;
    input += it.usage.input; output += it.usage.output; cache += it.usage.cacheRead + it.usage.cacheWrite;
  }
  return { input, output, cache, total: input + output + cache };
}

export const compactions = (items: readonly ChatItem[]): number => {
  const text = COMPACTED_DIVIDER();
  return items.filter((i) => i.kind === 'divider' && i.text === text).length;
};

export function lastTurn(items: readonly ChatItem[]): TurnItem | null {
  for (let i = items.length - 1; i >= 0; i--) { const it = items[i]!; if (it.kind === 'turn') return it; }
  return null;
}

/** Output tokens per second of the API time of a turn; null when unknown. */
export function outputSpeed(turn: TurnItem | null): number | null {
  if (!turn?.apiDurationMs || turn.apiDurationMs <= 0 || turn.usage.output <= 0) return null;
  return turn.usage.output / (turn.apiDurationMs / 1000);
}

export const PROMPT_CACHE_TTL_MS = 300_000;
/** Time left on the prompt cache written by the last turn; null when there is no timed turn. */
export function cacheRemaining(turn: TurnItem | null, now: number, ttlMs = PROMPT_CACHE_TTL_MS): number | null {
  if (!turn?.at) return null;
  const end = Date.parse(turn.at);
  // Capped at the TTL: the daemon's clock may run slightly ahead of the browser's.
  return Number.isFinite(end) ? Math.min(ttlMs, Math.max(0, end + ttlMs - now)) : null;
}

// ── Tools ────────────────────────────────────────────────────────────────────

/** Shown elsewhere in the HUD (agents / todos), so not in the tools line. */
const NOT_TOOLS = new Set(['Task', 'Agent', 'TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet']);
const PATH_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/** `mcp__server__tool` → `tool`. */
export const shortToolName = (name: string): string => (name.startsWith('mcp__') ? name.split('__').at(-1) || name : name);

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const basename = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p;

export function toolTarget(name: string, input: Record<string, unknown>): string | null {
  const str = (k: string) => (typeof input[k] === 'string' && input[k] ? (input[k] as string) : null);
  if (PATH_TOOLS.has(name)) { const p = str('file_path') ?? str('notebook_path'); return p ? basename(p) : null; }
  if (name === 'Glob' || name === 'Grep') return str('pattern') ? clip(str('pattern')!, 30) : null;
  if (name === 'Bash') { const c = str('command'); return c ? clip(c.replace(/\s+/g, ' ').trim(), 30) : null; }
  return null;
}

export interface RunningTool { name: string; target: string | null }
export interface DoneTool { name: string; count: number; errors: number }
export interface ToolActivity { running: RunningTool[]; done: DoneTool[]; more: number }

/** The main agent's tools since the last user message. A tool without a result counts as running only while the
 *  session is live (an interrupted turn leaves results missing for good). */
export function toolActivity(items: readonly ChatItem[], live: boolean, maxDone = 4): ToolActivity {
  let from = 0;
  for (let i = items.length - 1; i >= 0; i--) if (items[i]!.kind === 'user') { from = i + 1; break; }
  const tools = items.slice(from).filter((i): i is ToolItem => i.kind === 'tool' && i.agentRef === 'main' && !NOT_TOOLS.has(i.name));
  const running = live
    ? tools.filter((t) => t.result === null).slice(-2).map((t) => ({ name: shortToolName(t.name), target: toolTarget(t.name, t.input) }))
    : [];
  const byName = new Map<string, DoneTool>();
  for (const t of tools) {
    if (t.result === null) continue;
    const name = shortToolName(t.name);
    const d = byName.get(name) ?? { name, count: 0, errors: 0 };
    d.count++; if (!t.result.ok) d.errors++;
    byName.set(name, d);
  }
  const all = [...byName.values()].sort((a, b) => b.count - a.count);
  return { running, done: all.slice(0, maxDone), more: Math.max(0, all.length - maxDone) };
}

// ── Agents ───────────────────────────────────────────────────────────────────

export interface AgentLine { ref: AgentRef; kind: string; model: string | null; description: string; running: boolean; elapsedMs: number | null }

/** Running subagents (per `isRunning`, from the agent projection), then the last finished ones; at most `max`. */
export function agentLines(items: readonly ChatItem[], now: number, isRunning: (ref: AgentRef) => boolean, max = 3): AgentLine[] {
  const agents = items.filter((i): i is AgentItem => i.kind === 'agent');
  const callOf = (ref: AgentRef) => {
    const id = ref.startsWith('sub:') ? ref.slice(4) : null;
    return id ? items.find((i): i is ToolItem => i.kind === 'tool' && i.toolUseId === id) : undefined;
  };
  const line = (a: AgentItem, running: boolean): AgentLine => {
    const model = callOf(a.agentRef)?.input.model;
    const started = a.at ? Date.parse(a.at) : NaN;
    return {
      ref: a.agentRef, kind: a.agentKind || 'agent', model: typeof model === 'string' && model ? model : null,
      description: clip(a.description, 40), running, elapsedMs: running && Number.isFinite(started) ? now - started : null,
    };
  };
  const running = agents.filter((a) => isRunning(a.agentRef)).map((a) => line(a, true));
  const finished = agents.filter((a) => !isRunning(a.agentRef)).slice(-2).map((a) => line(a, false));
  return [...running, ...finished].slice(0, max);
}

// ── Todos ────────────────────────────────────────────────────────────────────

type TodoStatus = 'pending' | 'in_progress' | 'completed' | 'deleted';
interface Todo { content: string; status: TodoStatus }

function normStatus(v: unknown): TodoStatus {
  const s = typeof v === 'string' ? v.toLowerCase() : '';
  if (['completed', 'complete', 'done', 'finished'].includes(s)) return 'completed';
  if (['in_progress', 'in-progress', 'running', 'active', 'started'].includes(s)) return 'in_progress';
  if (['deleted', 'removed', 'cancelled', 'canceled'].includes(s)) return 'deleted';
  return 'pending';
}

export interface TodoSummary { current: string | null; done: number; total: number }

/** The main agent's todo list: the last TodoWrite, with TaskCreate / TaskUpdate applied on top. Null = no list. */
export function todoSummary(items: readonly ChatItem[]): TodoSummary | null {
  let todos: Todo[] | null = null;
  const ids = new Map<string, number>();
  for (const it of items) {
    if (it.kind !== 'tool' || it.agentRef !== 'main') continue;
    const inp = it.input;
    if (it.name === 'TodoWrite' && Array.isArray(inp.todos)) {
      todos = inp.todos.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
        .map((x) => ({ content: String(x.content ?? x.subject ?? ''), status: normStatus(x.status) }));
      ids.clear();
    } else if (it.name === 'TaskCreate') {
      todos ??= [];
      const content = [inp.subject, inp.description].find((v) => typeof v === 'string' && v) as string | undefined;
      todos.push({ content: content ?? 'Untitled task', status: 'pending' });
      // The created task's id comes back in the result ("Task #3 created…"); fall back to its 1-based position.
      const m = it.result && /#?(\d+)/.exec(it.result.summary);
      ids.set(m ? m[1]! : String(todos.length), todos.length - 1);
    } else if (it.name === 'TaskUpdate' && todos) {
      const key = inp.taskId ?? inp.id;
      const k = typeof key === 'number' || typeof key === 'string' ? String(key) : null;
      const idx = k == null ? -1 : ids.get(k) ?? (/^\d+$/.test(k) ? Number(k) - 1 : -1);
      const todo = todos[idx];
      if (!todo) continue;
      if (inp.status !== undefined) todo.status = normStatus(inp.status);
      if (typeof inp.subject === 'string' && inp.subject) todo.content = inp.subject;
    }
  }
  todos = todos?.filter((t) => t.status !== 'deleted') ?? null;
  if (!todos || todos.length === 0) return null;
  const done = todos.filter((t) => t.status === 'completed').length;
  const cur = todos.find((t) => t.status === 'in_progress');
  return { current: cur ? clip(cur.content, 50) : null, done, total: todos.length };
}
