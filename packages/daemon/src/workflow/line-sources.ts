import { isAbsolute, resolve, sep } from 'node:path';
import type { AppEvent } from '@af/shared';

/**
 * Claude's Bash keeps its cwd between calls: every top-level `cd <dir>` of the command moves it, in order (spec
 * sources §2.1) — `cmd; cd "<wt>" && git …` leaves the shell in <wt>. Subshells `( … )` and heredoc bodies don't count.
 */
export function nextShellCwd(cmd: string, cur: string): string {
  const { end } = shellSteps(cmd, cur);
  return end ?? cur; // a cd to an unknown target (~, $VAR, -): keep what we know
}

/** One top-level sub-command (heredoc bodies cut) and the shell cwd in effect when it runs (null after a cd to an unknown target). */
export interface ShellStep { seg: string; cwd: string | null }
export function shellSteps(cmd: string, cur: string): { steps: ShellStep[]; end: string | null } {
  let at: string | null = cur;
  const steps: ShellStep[] = [];
  for (const seg of topSegments(cmd.replace(HEREDOC_BODY, (m) => m.split('\n')[0]))) {
    steps.push({ seg, cwd: at });
    const d = leadingCd(seg);
    if (d === null) continue;
    at = at === null || d === '-' || d.startsWith('~') || d.includes('$') ? null : resolve(at, d);
  }
  return { steps, end: at };
}
const HEREDOC_BODY = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g;
/** Commands separated by `&&` `||` `;` or newlines, outside quotes and subshells (a single `|` pipe stays in its segment). */
function topSegments(cmd: string): string[] {
  const out: string[] = [];
  let cur = '', depth = 0, q: string | null = null;
  for (let n = 0; n < cmd.length; n++) {
    const c = cmd[n];
    if (q) { cur += c; if (c === q) q = null; else if (c === '\\' && q === '"') cur += cmd[++n] ?? ''; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '(') depth++;
    if (c === ')') depth = Math.max(0, depth - 1);
    const sep = c === ';' || c === '\n' ? 1 : (c === '&' || c === '|') && cmd[n + 1] === c ? 2 : 0;
    if (sep && depth === 0) { out.push(cur); cur = ''; n += sep - 1; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean); // a `( … )` subshell is one segment; its cd never matches leadingCd
}

/**
 * Target of a leading `cd <dir>` (`"…"` / `'…'` quoted paths may hold spaces; trailing redirections like `2>/dev/null`
 * are skipped), unresolved; null when there is none.
 */
export function leadingCd(cmd: string): string | null {
  const m = /^\s*cd\s+(?:"([^"]*)"|'([^']*)'|([^'"\s;&|<>]+))\s*(?:\d*>{1,2}\s*&?[^\s;&|<>]+\s*)*(?:&&|;|\n|$)/.exec(cmd);
  return m ? (m[1] ?? m[2] ?? m[3]) : null;
}

export interface Todo { key: string; title: string; status: 'pending' | 'in_progress' | 'completed'; firstSeq: number; at: string }
const TODO_STATUS = (s: unknown): Todo['status'] | 'deleted' | null =>
  s === 'pending' || s === 'in_progress' || s === 'completed' || s === 'deleted' ? s : null;

/** Claude's own todo list: latest TodoWrite snapshot per idea segment, plus TaskCreate/TaskUpdate (spec sources §2.3). */
export function todosOf(events: AppEvent[], segmentOf: (seq: number) => number): Todo[] {
  const snapshots = new Map<number, { e: AppEvent; todos: { content: string; status: Todo['status'] }[] }>();
  const created: { n: number; title: string; status: Todo['status'] | 'deleted'; firstSeq: number; at: string }[] = [];
  for (const e of events) {
    if (e.t !== 'tool.called' || e.agentRef !== 'main') continue;
    const inp = (e.input ?? {}) as Record<string, unknown>;
    if (e.name === 'TodoWrite' && Array.isArray(inp.todos)) {
      const todos = inp.todos
        .map((t) => (t && typeof t === 'object' ? t as Record<string, unknown> : {}))
        .filter((t) => typeof t.content === 'string' && TODO_STATUS(t.status) && t.status !== 'deleted')
        .map((t) => ({ content: t.content as string, status: t.status as Todo['status'] }));
      snapshots.set(segmentOf(e.seq), { e, todos });
    } else if (e.name === 'TaskCreate' && typeof inp.subject === 'string') {
      created.push({ n: created.length + 1, title: inp.subject, status: 'pending', firstSeq: e.seq, at: e.at });
    } else if (e.name === 'TaskUpdate' && inp.taskId !== undefined) {
      const t = created.find((c) => String(c.n) === String(inp.taskId));
      const st = TODO_STATUS(inp.status);
      if (t && st) t.status = st;
    }
  }
  const out: Todo[] = [];
  for (const [k, s] of [...snapshots].sort((a, b) => a[0] - b[0])) {
    s.todos.forEach((t, i) => out.push({ key: `todo:${k}:${i}`, title: t.content, status: t.status, firstSeq: s.e.seq, at: s.e.at }));
  }
  for (const c of created) if (c.status !== 'deleted') out.push({ key: `task:${c.n}`, title: c.title, status: c.status, firstSeq: c.firstSeq, at: c.at });
  return out;
}

export type BacklogSection = 'now' | 'ready' | 'inbox' | 'done';
/** `line`: 0-based line number of the item's `- ` line in the file. `checked`: its box is ticked (`- [x]`) — finished wherever it sits. */
export interface BacklogItem { key: string; text: string; section: BacklogSection; commit: string | null; index: number; line: number; marker: string | null; checked?: boolean }

/** Work-unit id hidden at the end of an item's first line (spec work-units §2.1). */
export const MARKER = /<!--\s*af:([a-z0-9]{6})\s*-->/;

const TRAILING_ARROW = /\s+→\s+(?:commit\s+\S+|\[[^\]]*\]\([^)]*\)|\S+)\s*$/;

/** Item text: no bullet, leading emoji, `_(note)_` (may contain arrows) or trailing `→ …` tails. */
const clean = (line: string): string => {
  let t = line
    .replace(/^-\s+(?:\[[ xX]\]\s+)?/, '')
    .replace(/^[\p{Extended_Pictographic}\uFE0F\s]+/u, '')
    .replace(/\s*_\((?:[^()]|\([^()]*\))*\)_/g, '')
    .trim();
  for (let prev = ''; prev !== t;) { prev = t; t = t.replace(TRAILING_ARROW, '').trim(); }
  return t;
};

/** Items of a `.backlogs/<slug>.md` file by section (spec sources §2.5). */
export function parseBacklog(md: string): BacklogItem[] {
  const out: BacklogItem[] = [];
  const seen = new Map<string, number>();
  let section: BacklogSection | null = null;
  const rows = md.split('\n');
  for (let ln = 0; ln < rows.length; ln++) {
    const line = rows[ln]!;
    const h = /^##(?!#)\s+(.*)$/.exec(line);
    if (h) {
      const w = /\b(now|ready|inbox|done)\b/i.exec(h[1]!)?.[1]?.toLowerCase();
      section = (w as BacklogSection | undefined) ?? null;
      continue;
    }
    if (!section || !line.startsWith('- ')) continue;
    const marker = MARKER.exec(line)?.[1] ?? null;
    const text = clean(line.replace(MARKER, ''));
    if (!text) continue;
    const commit = /→\s*commit\s+([0-9a-f]{7,40})/i.exec(line)?.[1] ?? null;
    const base = text.toLowerCase().slice(0, 40);
    const sk = `${section}:${base}`; // per section: an item moved Inbox -> Done keeps its key
    const n = (seen.get(sk) ?? 0) + 1;
    seen.set(sk, n);
    out.push({ key: n === 1 ? base : `${base}#${n}`, text, section, commit, index: out.length, line: ln, marker, ...(/^-\s+\[[xX]\]/.test(line) ? { checked: true } : {}) });
  }
  return out;
}

export const BACKLOG_PATH = /\/\.backlogs\/(?!README\.md|_template\.md)[^/\s'"]+\.md$/;
const BACKLOG_TOKEN = /(?:^|[\s'"=(])((?:[^\s'"=()<>|;&]*\/)?\.backlogs\/(?!README\.md|_template\.md)[^/\s'"()<>|;&]+\.md)/g;

/** Backlog files a session touched, first seq each (Read/Write/Edit or a Bash token), confined to cwd. */
export function backlogRefsOf(events: AppEvent[], cwd: string): Map<string, number> {
  const root = resolve(cwd);
  const inside = (p: string) => p.startsWith(root + sep);
  const out = new Map<string, number>();
  let shell = root;
  const add = (p: string, s: number) => { if (!/[$*:]/.test(p) && inside(p) && BACKLOG_PATH.test(p) && !out.has(p)) out.set(p, s); };
  for (const e of events) {
    if (e.t !== 'tool.called') continue;
    const inp = (e.input ?? {}) as Record<string, unknown>;
    if (typeof inp.file_path === 'string' && ['Read', 'Write', 'Edit', 'MultiEdit'].includes(e.name)) add(resolve(root, inp.file_path), e.seq);
    if (e.name === 'Bash' && typeof inp.command === 'string') {
      const base = nextShellCwd(inp.command, shell);
      for (const m of inp.command.matchAll(BACKLOG_TOKEN)) if (!m[1].startsWith('~')) add(isAbsolute(m[1]) ? m[1] : resolve(base, m[1]), e.seq);
      if (e.agentRef === 'main') shell = base;
    }
  }
  return out;
}
