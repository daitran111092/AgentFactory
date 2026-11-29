import { basename, dirname, isAbsolute, normalize, resolve } from 'node:path';
import { homedir } from 'node:os';
import { t, agentKey, applyAgentEvent, roleOf, type AgentMap, type AgentRef, type AppEvent, type LineAwaiting, type LineStation, type LineUnit, type LineWorker, type RocketOutcome, type SessionLineDTO, type WorkflowDTO } from '@af/shared';
import { deriveWorkflow } from './derive.ts';
import { reduceReports, reportedUnits, reportWarning } from './derive-reported.ts';
import { nextShellCwd, shellSteps, parseBacklog, todosOf, type BacklogItem } from './line-sources.ts';
import { similarity, tokensOf, type MatchedItem } from './work-units.ts';

/** One SDD ledger the tracker found for the session (spec session-line §4 / §5). */
export interface LedgerInput { dir: string; planPath: string | null; md: string | null; firstSeq: number; gone: boolean }
export interface LineInput {
  sessionId: string; cwd: string; events: AppEvent[];
  files: Record<string, string | null>; ledgers: LedgerInput[]; prev: SessionLineDTO | null; now: string;
  /** `matched`: the file's items with work-unit ids (LineTracker); without it units fall back to `bl:<path>#<key>`. */
  /**
   * `gone`: work units this file had that are no longer in it (deleted, or merged into another line) — never drawn, but
   * still binding candidates; their work follows the surviving item that covers them (spec work-units §3, item đã rời file).
   */
  backlogs?: { path: string; md: string | null; firstSeq: number; matched?: MatchedItem[]; gone?: { id: string; text: string }[] }[];
  /** Rocket ids the user confirmed (Confirm in the unit panel): dropped from the line. */
  confirmed?: string[];
}

/** Superpowers docs, or an AI-DLC construction unit: its `intent.md` is the spec, its `plans/*.md` the plan. */
export const SPEC_PATH = /\/docs\/(?:superpowers\/)?specs\/[^/]+\.md$|\/aidlc-docs\/construction\/[^/]+\/intent\.md$/;
export const PLAN_PATH = /\/docs\/(?:superpowers\/)?plans\/[^/]+\.md$|\/aidlc-docs\/construction\/[^/]+\/plans\/[^/]+\.md$/;
export const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
/** A spec or plan document (its own unit only when the session authors it — a Write or a truncating redirect). */
const isDoc = (p: string) => SPEC_PATH.test(p) || PLAN_PATH.test(p);
const BRAINSTORM = /^(?:superpowers:)?brainstorming$/;
const WRITING_PLANS = /^(?:superpowers:)?writing-plans$/;
const FINISHING = /^(?:superpowers:)?finishing-a-development-branch$/;
/** Subagent kinds that only read and report: brainstorm work, never a task of their own. */
const REVIEW_SKILL = /^(?:superpowers:)?(?:requesting-)?code-review$/;
const REVIEWER = /code-reviewer|\breviewer\b/i;
const RESEARCH_KINDS = new Set(['Explore', 'Plan', 'claude-code-guide', 'statusline-setup']);
const RANK: Record<RocketOutcome, number> = { done: 0, kept: 0, pr: 1, merged: 2, released: 3 };

/** A sub-command with a leading shell keyword dropped (`do git merge $b` is a git merge). */
const KEYWORD = /^(?:do|then|else|\{)\s+/;
/** The `rtk` / `rtk proxy` wrapper in front of a sub-command is transparent: `rtk proxy git merge x` is `git merge x`. */
export const unwrapRtk = (cmd: string): string => cmd.replace(/(^|&&|\|\||[;|\n(])(\s*)rtk\s+(?:proxy\s+)?(?=[\w./~])/g, '$1$2');
/**
 * `for V in a b c; do BODY; done` unrolled into BODY once per value, `$V` / `${V}` substituted (so a merge loop names its
 * branches); anything else unchanged.
 */
export function unrollLoops(cmd: string): string {
  return cmd.replace(/\bfor\s+(\w+)\s+in\s+([^;\n]*?)\s*[;\n]\s*do\s+([\s\S]*?)\s*[;\n]\s*done\b/g, (_, v: string, list: string, body: string) =>
    list.split(/\s+/).filter(Boolean).map((x) => body.replace(new RegExp(`\\$\\{?${v}\\}?(?!\\w)`, 'g'), x.replace(/^(["'])(.*)\1$/, '$2'))).join(' ; '));
}

/** Outcome of a shell command, only when the verb sits at a command position (not inside a grep/echo). */
export function outcomeOf(cmd: string): RocketOutcome | null {
  let best: RocketOutcome | null = null;
  const bare = unwrapRtk(cmd).replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""'); // quoted text is data, not commands
  for (const raw of bare.split(/&&|\|\||[;|\n]/)) {
    const c = raw.trim().replace(KEYWORD, '');
    const o: RocketOutcome | null =
      /^(?:pnpm|npm run|yarn)\s+release:local\b/.test(c) ? 'released'
        : /^git\s+(?:-C\s+\S+\s+)?merge(?![\w-])/.test(c) ? 'merged'
          : /^gh\s+pr\s+create\b/.test(c) || /^git\s+(?:-C\s+\S+\s+)?push\b.*\s-u\b/.test(c) ? 'pr' : null;
    if (o && (!best || RANK[o] > RANK[best])) best = o;
  }
  return best;
}

/** Branch a `git merge <branch>` / `git push -u <remote> <branch>` segment of the command names (quoted text neutralised), else null. */
export function branchOf(cmd: string, o: RocketOutcome): string | null {
  return branchesOf(cmd, o)[0] ?? null;
}
/** Every branch the `git merge` / `git push -u` sub-commands of a command name (merge loops unrolled, octopus merges too), in order. */
export function branchesOf(cmd: string, o: RocketOutcome): string[] {
  const out: string[] = [];
  const bare = unrollLoops(unwrapRtk(cmd)).replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');
  for (const raw of bare.split(/&&|\|\||[;|\n]/)) {
    const c = raw.trim().replace(KEYWORD, '');
    const m = o === 'merged' ? /^git\s+(?:-C\s+\S+\s+)?merge(?![\w-])(.*)$/.exec(c) : o === 'pr' ? /^git\s+(?:-C\s+\S+\s+)?push\b(.*)$/.exec(c) : null;
    if (!m) continue;
    const args: string[] = [];
    const toks = m[1].trim().split(/\s+/).filter(Boolean);
    for (let n = 0; n < toks.length; n++) {
      if (toks[n].startsWith('-')) { if (o === 'merged' && /^-(?:m|F|s|X)$|^--(?:message|file|strategy|strategy-option)$/.test(toks[n])) n++; continue; }
      if (/^\d*[<>]/.test(toks[n])) continue;            // a redirection (`2>&1`) is not a branch
      args.push(toks[n]);
    }
    // `git merge a b c` (octopus) merges every branch it names; `git push <remote> <branch>` names one.
    for (const b of o === 'merged' ? args : args.slice(1, 2)) {
      const br = b && b !== '""' ? b.split(':').pop()!.replace(/\)+$/, '').replace(/[~^]\d*$/, '') : '';
      if (br) out.push(br);
    }
  }
  return out;
}

const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g;
const SCRATCH = /^(?:\/tmp\/|\/private\/tmp\/|\/dev\/)/;

/** A file an in-place edit writes: the file itself (`exact`), or some file under that directory prefix (`M + name`). */
export interface EditTarget { path: string; exact: boolean }
/**
 * One in-place edit of a command: `at` is the cwd of its sub-command (null after a cd to an unknown place); `targets`
 * the absolute files it writes, null when they can't be told (`sed -i … $F`, `open(sys.argv[1], 'w')`, git commit).
 */
export interface BashEdit { at: string | null; targets: EditTarget[] | null }

/**
 * Files a shell command writes (spec session-line §4, Bash edits): redirect / tee targets resolved against the cwd of
 * their own sub-command (every top-level `cd`, quoted paths too), plus `edits` for in-place edits (sed -i, python
 * open(…,'w'), git commit / git apply) — except backlog housekeeping (only `.backlogs/` or scratch targets). `code`: there
 * is such an edit; `codeAt`: the cwd of the first one. Whether an edit is inside the repo is the caller's call (`edits`).
 * Heredoc bodies and quoted text are data, not commands. Scratch paths (/tmp, /dev) never count. `authored`: the paths a
 * truncating `>` / plain `tee` (re)writes whole — an append (`>>`, `tee -a`) only touches a file.
 */
export function bashWrites(cmd: string, cwd: string, shell?: string): { paths: string[]; authored: string[]; code: boolean; codeAt: string | null; edits: BashEdit[] } {
  cmd = unwrapRtk(cmd);
  const { steps } = shellSteps(cmd, shell ?? cwd);
  const vars = new Map<string, string>();
  const paths: string[] = [];
  const authored: string[] = [];
  const pieces: Piece[] = [];
  for (const { seg, cwd: at } of steps) {
    const bare = withVars(seg.replace(QUOTED, '""'), vars);
    const targets: [string, boolean][] = [];            // [target, whole file]
    for (const m of bare.matchAll(/(?:^|[^\d&>=<\-])(>{1,2})\s*([^\s;&|<>()]+)/g)) targets.push([m[2], m[1] === '>']);
    for (const m of bare.matchAll(/\btee\s+(-a\s+)?([^\s;&|<>()]+)/g)) targets.push([m[2], !m[1]]);
    for (const [t, whole] of targets) {
      if (t.startsWith('&') || t === '""' || t.includes('$') || t.startsWith('~')) continue;
      const p = isAbsolute(t) ? resolve(t) : at ? resolve(at, t) : null;
      if (p && !SCRATCH.test(p)) { paths.push(p); if (whole) authored.push(p); }
    }
    const argv = pyArgv(withVars(seg, vars));
    for (const piece of bare.split('|')) pieces.push({ c: piece.trim(), at, py: /\bpython3?\b/.test(seg), ...(argv ? { argv } : {}) });
    // A plain `V=value` (quoted or not) is seen by the sub-commands after it.
    const as = /^(?:export\s+)?(\w+)=(?:"([^"$`]*)"|'([^']*)'|([^\s"'$`;&|()]+))$/.exec(seg);
    if (as) vars.set(as[1], as[2] ?? as[3] ?? as[4]);
  }
  const hits: [number, string[] | null | EditTarget[]][] = [];
  const py = pyAt(cmd, pieces);
  if (py) hits.push([py.i, py.targets]);
  pieces.forEach((x, n) => { const f = sedFiles(x); if (f !== undefined) hits.push([n, f]); });
  const git = gitAt(pieces);
  if (git !== undefined) hits.push([git, null]);
  const edits: BashEdit[] = [];
  for (const [n, raw] of hits.sort((a, b) => a[0] - b[0])) {
    const at = pieces[n].at;
    // A python path literal may carry a shell variable (unquoted heredoc): `M=/x; … open('$M/a.md','w')`.
    const ts = raw?.map((t) => (typeof t === 'string' ? located(t, true, at) : located(withVars(t.path, vars), t.exact, at))) ?? null;
    if (ts && ts.length > 0 && ts.every(housekeeping)) continue;
    edits.push({ at, targets: ts && ts.length > 0 && ts.every((t) => isAbsolute(t.path)) ? ts : null });
  }
  return { paths: [...new Set(paths)], authored: [...new Set(authored)], code: edits.length > 0, codeAt: edits[0]?.at ?? null, edits };
}

/** `argv`: the python invocation's `sys.argv` (argv[0] the script, `-` or `-c`), when the sub-command runs one. */
interface Piece { c: string; at: string | null; py: boolean; argv?: string[] }
/** `sys.argv` of a `python3 [opts] (-|-c code|script) args…` sub-command (vars substituted, quotes dropped; stops at a redirection / heredoc). */
function pyArgv(seg: string): string[] | undefined {
  const m = /(?:^|\s)python3?\s+([^\n]*)/.exec(seg.split('\n')[0]);
  if (!m) return undefined;
  const toks = [...m[1].matchAll(new RegExp(ARG, 'g'))].map((a) => a[1]);
  const out: string[] = [];
  for (let n = 0; n < toks.length; n++) {
    const t = toks[n];
    if (/^\d*[<>]/.test(t) || t.startsWith('<<')) break;
    if (!out.length && t === '-c') { out.push('-c'); n++; continue; }
    if (!out.length && t.startsWith('-') && t !== '-') continue;
    out.push(unquote(t));
  }
  return out.length ? out : undefined;
}
const QUOTED = /"(?:[^"\\]|\\.)*"|'[^']*'/g;
/**
 * Backlog housekeeping (spec work-units §3): in-place writes whose only targets are under `.backlogs/` (or scratch
 * paths like /tmp), once normalised against their cwd, are not code edits.
 */
const BACKLOG_DIR = /(?:^|\/)\.backlogs(?:\/|$)/;
const located = (f: string, exact: boolean, at: string | null): EditTarget =>
  ({ path: f.includes('$') ? f : isAbsolute(f) ? resolve(f) : at ? resolve(at, f) : normalize(f), exact });
const housekeeping = (t: EditTarget) => !t.path.includes('$') && !t.path.startsWith('..')
  && (t.exact ? /(?:^|\/)\.backlogs\//.test(t.path) || SCRATCH.test(t.path) : BACKLOG_DIR.test(t.path) || SCRATCH.test(`${t.path}/`));
const backlogOnly = (files: string[], at: string | null) => files.length > 0 && files.every((f) => housekeeping(located(f, true, at)));
/** `$V` / `${V}` replaced by the nearest preceding plain `V=value` of the command (`F=/tmp/x; sed -i … $F/a.md`). */
const withVars = (bare: string, vars: Map<string, string>): string =>
  bare.replace(/\$\{?(\w+)\}?/g, (m, v: string) => vars.get(v) ?? m);
const operands = (args: string) => args.split(/\s+/).filter((t) => t && t !== '""' && !t.startsWith('-') && !/[<>]/.test(t));

/** Top-level arguments of the call whose `(` sits at `open` (quotes and nested brackets kept whole); null when unbalanced. */
function callArgs(src: string, open: number): string[] | null {
  const out: string[] = [];
  let cur = '', depth = 0, q: string | null = null;
  for (let n = open + 1; n < src.length; n++) {
    const c = src[n];
    if (q) { cur += c; if (c === '\\') cur += src[++n] ?? ''; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    if (c === ')' || c === ']' || c === '}') { if (depth === 0) { out.push(cur.trim()); return out; } depth--; }
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  return null;
}
/** `a + b + c` split at its top-level `+` (quotes and brackets kept whole). */
function plusParts(expr: string): string[] {
  const out: string[] = [];
  let cur = '', depth = 0, q: string | null = null;
  for (let n = 0; n < expr.length; n++) {
    const c = expr[n];
    if (q) { cur += c; if (c === '\\') cur += expr[++n] ?? ''; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    if (c === ')' || c === ']' || c === '}') depth--;
    if (c === '+' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}
const PY_STR = /^(['"])([^'"\\]*)\1$/;
const PY_FSTR = /^[fF](['"])([^'"\\]*)\1$/;
/**
 * What a python path expression names, read `before` its use: a literal, a variable with a nearest-preceding literal
 * assignment, `VAR + name`, `f"{VAR}/{name}"`, `os.path.join(VAR, …)`. A part that can't be told (a loop variable, an
 * argument) after a known start makes the start a directory prefix (`exact: false`); an unknown start ⇒ null.
 */
function pyPath(expr: string, before: string, depth = 0, argv?: string[]): EditTarget | null {
  const x = expr.trim();
  if (depth > 6 || !x) return null;
  const av = /^sys\.argv\[(\d+)\]$/.exec(x);
  if (av) { const v = argv?.[Number(av[1])]; return v && !v.includes('$') ? { path: v, exact: true } : null; }
  const home = /^(?:os\.path\.)?expanduser\(/.exec(x);
  if (home && x.endsWith(')')) {
    const v = pyPath(x.slice(home[0].length, -1), before, depth + 1, argv);
    return v && /^~(?=\/|$)/.test(v.path) ? { ...v, path: homedir() + v.path.slice(1) } : v;
  }
  const lit = PY_STR.exec(x);
  if (lit) return lit[2] ? { path: lit[2], exact: true } : null;
  const f = PY_FSTR.exec(x);
  if (f) {
    let path = '';
    const parts = f[2].split(/(\{[^{}]*\})/).filter(Boolean);
    for (let n = 0; n < parts.length; n++) {
      const hole = /^\{\s*([A-Za-z_]\w*)\s*\}$/.exec(parts[n]);
      if (!parts[n].startsWith('{')) { path += parts[n]; continue; }
      const v = hole ? pyPath(hole[1], before, depth + 1, argv) : null;
      if (v?.exact) { path += v.path; continue; }
      return v && n === 0 ? v : path ? { path, exact: false } : null;
    }
    return path ? { path, exact: true } : null;
  }
  const parts = plusParts(x);
  if (parts.length > 1) {
    let acc = pyPath(parts[0], before, depth + 1, argv);
    for (const part of parts.slice(1)) {
      if (!acc?.exact) break;
      const v = pyPath(part, before, depth + 1, argv);
      acc = v?.exact ? { path: acc.path + v.path, exact: true } : { path: acc.path, exact: false };
    }
    return acc;
  }
  const join = /^(?:os\.path\.join|join)\(/.exec(x);
  if (join && x.endsWith(')')) {
    const args = callArgs(x, join[0].length - 1);
    if (!args?.length) return null;
    let acc = pyPath(args[0], before, depth + 1, argv);
    for (const a of args.slice(1)) {
      if (!acc?.exact) break;
      const v = pyPath(a, before, depth + 1, argv);
      acc = v?.exact ? { path: v.path.startsWith('/') ? v.path : `${acc.path.replace(/\/+$/, '')}/${v.path}`, exact: true } : { path: acc.path, exact: false };
    }
    return acc;
  }
  if (/^[A-Za-z_]\w*$/.test(x)) {
    const as = [...before.matchAll(new RegExp(`(?:^|[\\s;"'])${x}\\s*=(?!=)\\s*([^\\n;]+)`, 'g'))].at(-1);
    return as ? pyPath(as[1], before.slice(0, as.index), depth + 1, argv) : null;
  }
  return null;
}
/**
 * Piece of a python write (open(…,'w'), write_text…) and the files it writes — undefined when there is none; targets null
 * when one of them can't be told.
 */
function pyAt(cmd: string, pieces: Piece[]): { i: number; targets: EditTarget[] | null } | undefined {
  const other = /\.write_text\(|\.write_bytes\(/.test(cmd);
  const opens = [...cmd.matchAll(/\bopen\(/g)].map((m) => ({ args: callArgs(cmd, m.index + m[0].length - 1), index: m.index }))
    .filter((o) => o.args === null ? /^open\([^)]*,\s*\\?['"][wa]b?\+?\\?['"]/.test(cmd.slice(o.index)) : o.args.slice(1).some((a) => /^(?:mode\s*=\s*)?\\?['"][wa]b?\+?\\?['"]$/.test(a)));
  if (!opens.length && !other) return undefined;
  const i = Math.max(0, pieces.findIndex((x) => x.py));
  if (other) return { i, targets: null };
  const runs = pieces.filter((x) => x.argv);
  const argv = runs.length === 1 ? runs[0].argv : undefined; // several python runs: whose argv an open() sees can't be told
  const targets: EditTarget[] = [];
  for (const o of opens) {
    const t = o.args ? pyPath(o.args[0], cmd.slice(0, o.index), 0, argv) : null;
    if (!t) return { i, targets: null };
    targets.push(t);
  }
  return { i, targets };
}
/** File operands of a `sed -i` piece (quoted script / suffix are neutralised to ""); undefined when it is not one. */
function sedFiles(x: Piece): string[] | null | undefined {
  const m = /\bsed\s+((?:-\w+\s+)*-i\b.*)$/.exec(x.c);
  if (!m) return undefined;
  const files = operands(m[1].replace(/^(?:-\w+\s+)*-i\S*/, ''));
  return files.length ? files : null;
}
/** Piece of a git commit / apply — undefined when there is none, or the commit only takes what a `git add` of backlog files staged. */
function gitAt(pieces: Piece[]): number | undefined {
  const git = (x: Piece, i: number) => { const m = /^git\s+(?:-C\s+\S+\s+)?(commit|apply|add)\b(.*)$/.exec(x.c); return m ? { kind: m[1], args: m[2], at: x.at, i } : null; };
  const cmds = pieces.map(git).filter((m): m is NonNullable<typeof m> => !!m);
  const adds = cmds.filter((m) => m.kind === 'add');
  const addsBacklog = adds.length > 0 && adds.every((m) => !/(?:^|\s)(?:-A|--all|-u|--update|\.)(?:\s|$)/.test(m.args) && backlogOnly(operands(m.args), m.at));
  return cmds.find((m) => m.kind === 'apply' || (m.kind === 'commit' && (/(?:^|\s)(?:-\w*a\w*|--all)(?:\s|$)/.test(m.args) || !addsBacklog)))?.i;
}

/** Paths a tool call writes: Write/Edit file_path, or Bash redirect targets (used by the tracker to read spec/plan files). */
export function writtenPaths(e: AppEvent, cwd: string): string[] {
  if (e.t !== 'tool.called') return [];
  const inp = (e.input ?? {}) as Record<string, unknown>;
  if (EDIT_TOOLS.has(e.name) && typeof inp.file_path === 'string') return [inp.file_path];
  if (e.name === 'Bash' && typeof inp.command === 'string') return bashWrites(inp.command, cwd).paths;
  return [];
}

const isDocPath = (rel: string) => rel.startsWith('docs/') || rel.startsWith('aidlc-docs/') || rel.startsWith('.superpowers/') || rel.includes('/.superpowers/');
const BUILD_DESC = /\bTask\s+\d+\b|\bfinal\b/i;
const BUILD_CMD = /task-start|task-done|review-package/;
const h1 = (md: string | null | undefined): string | null => /^#\s+(.+?)\s*$/m.exec(md ?? '')?.[1] ?? null;
const specRef = (md: string | null | undefined): string | null => {
  const m = /^\*\*Spec:\*\*\s*(.+?)\s*$/m.exec(md ?? '');
  const v = m?.[1].replace(/`/g, '').trim().split(/\s+/)[0];
  return v || null;
};
const backlogRef = (md: string | null | undefined): string | null => /^\*\*Backlog:\*\*\s*`?af:([a-z0-9]{6})\b/m.exec(md ?? '')?.[1] ?? null;
const BRANCH_TOKEN = /`((?:feat|feature|fix|bugfix|hotfix|docs|chore|refactor|perf|test|build|ci|style|release)\/[^`\s]+)`/g;
const ARG = `("[^"]*"|'[^']*'|[^\\s;&|'"]+)`;
const unquote = (a: string) => a.replace(/^(["'])([\s\S]*)\1$/, '$2');
/**
 * Worktree dir ↔ branch pairs a shell command creates (spec work-units §3.2): `git worktree add <dir> -b <branch>` and
 * `git [-C <dir>] checkout -b <branch>` / `switch -c <branch>` (dir = -C, else the shell cwd after a leading cd).
 */
function branchDirs(cmd: string, shell: string): [string, string, 'add' | 'checkout'][] {
  const out: [string, string, 'add' | 'checkout'][] = [];
  for (const m of cmd.matchAll(new RegExp(`\\bgit\\s+(?:-C\\s+${ARG}\\s+)?worktree\\s+add\\b([^;&|\\n]*)`, 'g'))) {
    const base = m[1] ? resolve(shell, unquote(m[1])) : shell;
    const args = [...m[2].matchAll(new RegExp(ARG, 'g'))].map((a) => unquote(a[1]));
    let dir: string | null = null, branch: string | null = null;
    for (let n = 0; n < args.length; n++) {
      if (/^-[bB]$/.test(args[n])) { branch = args[++n] ?? null; continue; }
      if (args[n].startsWith('-')) continue;
      dir ??= args[n];
    }
    if (dir && branch) out.push([resolve(base, dir), branch, 'add']);
  }
  for (const m of cmd.matchAll(new RegExp(`\\bgit\\s+(?:-C\\s+${ARG}\\s+)?(?:checkout\\s+-[bB]|switch\\s+-[cC])\\s+${ARG}`, 'g'))) {
    out.push([m[1] ? resolve(shell, unquote(m[1])) : shell, unquote(m[2]), 'checkout']);
  }
  return out;
}
/** Branches a plain `git [-C <dir>] checkout <branch>` / `switch <branch>` moves a dir to (options skipped; `--` means paths). */
function checkouts(cmd: string, shell: string): [string, string][] {
  const out: [string, string][] = [];
  for (const m of cmd.matchAll(new RegExp(`\\bgit\\s+(?:-C\\s+${ARG}\\s+)?(?:checkout|switch)\\b([^;&|\\n]*)`, 'g'))) {
    const args = [...m[2].matchAll(new RegExp(ARG, 'g'))].map((a) => unquote(a[1]));
    if (args.includes('--') || args.some((a) => /^-[bBcC]$/.test(a))) continue;
    const br = args.find((a) => !a.startsWith('-'));
    if (br) out.push([m[1] ? resolve(shell, unquote(m[1])) : shell, br]);
  }
  return out;
}
/** Branches that are a main line wherever they are checked out. */
const BASE_BRANCH = /^(?:main|master|develop|release\/.+)$/;
/**
 * What one sub-command does to a checkout's branch (options skipped, redirections and pipes cut): `git worktree add <dir>
 * [-b <br>] [<commit-ish>]` makes a linked worktree (`add`), `git [-C <dir>] checkout -b|-B <br>` / `switch -c|-C <br>` a new
 * branch (`new`), a plain `checkout <br>` / `switch <br>` moves there (`move`; `-` is the previous branch). `at`: the
 * sub-command's cwd (null: unknown).
 */
interface HeadMove { dir: string; branch: string; how: 'add' | 'new' | 'move' }
function headMove(seg: string, at: string | null): HeadMove | null {
  const m = new RegExp(`^\\(?\\s*(?:(?:do|then|else|\\{)\\s+)?git\\s+(?:-C\\s+${ARG}\\s+)?(worktree\\s+add|checkout|switch)(?![\\w-])([^|]*)`).exec(seg.trim());
  if (!m) return null;
  const c = m[1] ? unquote(m[1]) : null;
  const base = c === null ? at : c.includes('$') || c.startsWith('~') ? null : at ? resolve(at, c) : isAbsolute(c) ? c : null;
  if (!base) return null;
  const toks = [...m[3].replace(/\d*[<>]{1,2}&?\s*[^\s;&|]*/g, ' ').matchAll(new RegExp(ARG, 'g'))].map((a) => unquote(a[1]));
  let made: string | null = null;
  const pos: string[] = [];
  for (let n = 0; n < toks.length; n++) {
    if (toks[n] === '--') return null;                    // paths, not a branch
    if (/^-[bBcC]$|^--orphan$/.test(toks[n])) { made = toks[++n] ?? null; continue; }
    if (toks[n].startsWith('-') && toks[n] !== '-') continue;
    pos.push(toks[n]);
  }
  const named = (b: string | undefined) => (b && !b.includes('$') ? b.replace(/^origin\//, '') : null);
  if (/^worktree/.test(m[2])) {
    if (!pos[0] || pos[0].includes('$')) return null;
    const dir = resolve(base, pos[0]);
    const branch = named(made ?? pos[1] ?? basename(dir));
    return branch ? { dir, branch, how: 'add' } : null;
  }
  const branch = made ? named(made) : pos[0] === '-' ? '-' : named(pos[0]);
  return branch ? { dir: base, branch, how: made ? 'new' : 'move' } : null;
}
/** Isolation worktree a path sits in (`.claude/worktrees/<name>`, `.worktrees/<name>`). */
const isolationRoot = (p: string): string | undefined => /^(.*\/\.(?:claude\/)?worktrees\/[^/]+)(?:\/|$)/.exec(p)?.[1];
const escRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Outcome fallback rule: a worktree dir matches a branch when its name ends with the branch's last path segment. */
const slugRe = (branch: string): RegExp | null => {
  const slug = branch.split('/').filter(Boolean).at(-1);
  return slug ? new RegExp(`^(?:.*-)?${escRe(slug)}$`) : null;
};
const worktreeOf = (planPath: string) => planPath.replace(/\/docs\/(?:superpowers\/)?plans\/[^/]+$/, '');
/** A backlog line as a title: markdown bold markers dropped (display only — matching and ids use the raw text). */
const plain = (s: string) => s.replace(/\*\*|__/g, '').replace(/\s{2,}/g, ' ').trim();
const short = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);
const STATION_OF: Record<WorkflowDTO['tasks'][number]['station'], LineStation> =
  { queued: 'queued', implement: 'implement', review: 'review', fix: 'fix', done: 'assemble' };
const EMOJI: Partial<Record<LineUnit['kind'], string>> = { idea: '💡', spec: '📄', plan: '📋', rocket: '🚀' };

/** Session Line from events + files + ledgers (spec session-line §4). Pure; never throws. */
export function deriveSessionLine(i: LineInput): SessionLineDTO {
  try { return derive(i); } catch {
    return { sessionId: i.sessionId, mode: 'chat', units: [idea0(i.events[0]?.at ?? null)], workers: [], asks: [], recent: [], warning: t('line.buildFailed'), updatedAt: i.now };
  }
}

/** A backlog item as a line unit source: its unit id, every text it has (copies too) and the branches it names. */
interface BlItem { id: string; item: BacklogItem; path: string; copies: MatchedItem['copies']; texts: string[]; branches: string[]; seq: number }

/** What links work to an item: a drawn item, or a gone one standing in for its absorber (`gone:<id>` when nothing covers it). */
interface Cand { id: string; path: string; texts: string[]; branches: string[]; raw?: string }
const branchesIn = (texts: string[]): string[] => [...new Set(texts.flatMap((t) => [...t.matchAll(BRANCH_TOKEN)].map((m) => m[1])))];
const isFinished = (it: BacklogItem) => it.section === 'done' || it.checked === true;
const SECTIONS: BacklogItem['section'][] = ['done', 'now', 'ready', 'inbox'];
const LEAD_CODE = /[A-Za-z]+-\d+/;
/** Item codes a text names, shorthand expanded (`TASK-357/366/367` gives task-357, task-366, task-367). */
function codesIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.toLowerCase().matchAll(/\b([a-z]+)-(\d+)((?:\s*\/\s*\d+)*)/g)) {
    out.add(`${m[1]}-${m[2]}`);
    for (const n of m[3].split('/')) if (n.trim()) out.add(`${m[1]}-${n.trim()}`);
  }
  return [...out];
}
/** What identifies an item at a glance: its first code (`TASK-107`), else its first two significant tokens. */
function leadOf(text: string): string[] {
  const code = LEAD_CODE.exec(text)?.[0].toLowerCase();
  if (code) return [code];
  const two = [...tokensOf(text)].slice(0, 2);
  return two.length === 2 ? two : [];
}
/**
 * The surviving item of the same file that covers a gone one (spec work-units §3, item đã rời file): the most similar (>= 0.5), else —
 * a line that lists several items is like none of them — one whose text holds the gone item's lead. Ties: finished
 * first, then the most advanced section, then file order.
 */
function absorberOf(text: string, here: BlItem[]): BlItem | undefined {
  const order = (a: BlItem, b: BlItem) => Number(isFinished(b.item)) - Number(isFinished(a.item))
    || SECTIONS.indexOf(a.item.section) - SECTIONS.indexOf(b.item.section) || a.item.index - b.item.index;
  const like = here.map((x) => ({ x, s: Math.max(...x.texts.map((t) => similarity(text, t))) })).filter((c) => c.s >= 0.5)
    .sort((a, b) => b.s - a.s || order(a.x, b.x));
  if (like.length) return like[0].x;
  const lead = leadOf(text);
  if (!lead.length) return undefined;
  return here.filter((x) => { const T = new Set(x.texts.flatMap((t) => [...tokensOf(t)])); return lead.every((t) => T.has(t)); }).sort(order)[0];
}

/** An approval / decision cue (vi + en, lower-cased): counts without a "?" only in a sentence that addresses you. */
const CUE = /duyệt|đồng ý|ổn chưa|ok không|ok chưa|được không|xác nhận|\b(?:approve|sign[ -]?off|look good|go ahead|proceed|confirm)\b/u;
/** Cues that address you by themselves ("chờ bạn chọn", "let me know", "your call"). */
const YOUR_CUE = /(?<!\p{L})(?:chờ bạn|đợi bạn|bạn chọn|bạn quyết)(?!\p{L})|\b(?:let me know|your call)\b/u;
/** The sentence addresses you (vi: bạn / anh / chị; en: you / your). */
const YOU = /(?<!\p{L})(?:bạn|anh|chị)(?!\p{L})|\b(?:you|your)\b/u;
const cueFor = (x: string) => { const l = x.toLowerCase(); return YOUR_CUE.test(l) || (CUE.test(l) && YOU.test(l)); };
const AWAIT_MAX = 80;
/**
 * The asking sentence of an assistant message, else null: its last non-empty paragraph ends with "?" or has a sentence
 * with a cue that addresses you (not "until the PO confirms"); the sentence is that paragraph's last one ending with
 * "?", else its first such cue sentence (markdown dropped, ≤ 80 chars).
 */
export function askOf(text: string): string | null {
  const para = text.replace(/```[\s\S]*?```/g, '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).at(-1);
  if (!para) return null;
  const flat = para.replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
  const asks = /\?\s*$/.test(flat);
  const sentences = flat.split(/(?<=[.?!…])\s+/).filter(Boolean);
  if (!asks && !sentences.some(cueFor)) return null;
  const pick = [...sentences].reverse().find((x) => x.endsWith('?')) ?? sentences.find(cueFor) ?? flat;
  return pick.length > AWAIT_MAX ? `${pick.slice(0, AWAIT_MAX - 1).trimEnd()}…` : pick;
}

const idea0 = (since: string | null): LineUnit =>
  ({ id: 'idea:0', kind: 'idea', title: 'Discussion', parentId: null, rootId: 'idea:0', station: 'brainstorm', state: 'waiting', since });

function derive(i: LineInput): SessionLineDTO {
  const works = reduceReports(i.events);                // reported line (spec reported-line §4): any report ⇒ report mode
  const units = new Map<string, LineUnit>();
  const seqOf = new Map<string, number>();              // unit id → seq it appeared at (ordering, outcome matching)
  const put = (x: LineUnit, s: number) => { if (!units.has(x.id)) seqOf.set(x.id, s); units.set(x.id, x); return x; };
  const cwd = i.cwd.replace(/\/+$/, '');
  let agents: AgentMap = {};
  let k = 0;
  const shells = new Map<string, string>();             // agentRef → that agent's shell cwd (every shell starts at the session cwd)
  let superpowers = false;
  let lastUser: string | null = null;
  let userSeq = -1;                                     // last message.user or "Mark Done" (either clears awaiting)
  let said: AppEvent | null = null;                     // last main message.assistant
  let lastLifecycle: 'brainstorm' | 'plans' | 'build' | 'finish' | null = null;
  const brainstormSeqs: number[] = [];
  const plans: { path: string; k: number; seq: number; link?: string }[] = [];
  const boundedEdit = new Map<number, { at: string; seq: number; path?: string; item?: string }>(); // item: the one Now item main works on
  const finishes: number[] = [];
  const outcomes: { seq: number; o: RocketOutcome; cmd: string }[] = [];
  const mainCommits: number[] = [];                     // seqs of main's `git commit` on the main line (base branch): ships a bounded idea as kept
  const reviews: number[] = [];                         // seqs of code reviews (review skill / reviewer subagent): a bounded task goes to review
  const codeSeqs: number[] = [];                        // seqs of code edits: one after a review is its fix
  const pending = new Set<string>();
  const ensureIdea0 = (e: AppEvent) => { if (!units.has('idea:0')) put(idea0(e.at), e.seq); };
  const segOf = new Map<string, number>();              // spec/plan/task/rocket id → idea segment it belongs to (outcomes, consumption)

  // Backlog items (spec work-units §3), known up front so specs, plans, worktrees and subagents can link to them.
  const items: BlItem[] = [];
  for (const b of i.backlogs ?? []) {
    const rows = (b.md ?? '').split('\n');
    const list = b.matched
      ? b.matched.map((m) => ({ id: `bl:${m.id}`, alt: `bl:${m.id}#${b.path}`, item: m.item, copies: m.copies }))
      : parseBacklog(b.md ?? '').map((it) => ({ id: `bl:${b.path}#${it.key}`, alt: `bl:${b.path}#${it.key}#${it.section}`, item: it, copies: [] }));
    for (const x of list) {
      const texts = [x.item.text, ...x.copies.map((c) => c.text)];
      const branches = branchesIn([rows[x.item.line] ?? '', ...texts]);
      // The same marker in two backlog files (a line copied across files): keep both, the later one path-qualified.
      items.push({ id: items.some((y) => y.id === x.id) ? x.alt : x.id, item: x.item, path: b.path, copies: x.copies, texts, branches,
        seq: b.firstSeq + (x.item.index + 1) / 1000 });
    }
  }
  // Gone items: candidates like the drawn ones, under their absorber's id — or `gone:<id>`, which owns work and draws nothing.
  const cands: Cand[] = [...items];
  const remembered = new Set<string>();                 // backlog files whose gone units are known
  for (const b of i.backlogs ?? []) {
    if (Array.isArray(b.gone)) remembered.add(b.path);
    const here = items.filter((x) => x.path === b.path);
    for (const g of Array.isArray(b.gone) ? b.gone : []) {
      if (typeof g?.id !== 'string' || typeof g.text !== 'string' || items.some((x) => x.id === `bl:${g.id}`)) continue;
      cands.push({ id: absorberOf(g.text, here)?.id ?? `gone:${g.id}`, path: b.path, raw: g.id, texts: [g.text], branches: branchesIn([g.text]) });
    }
  }
  const drawn = (id: string | undefined) => (id?.startsWith('gone:') ? undefined : id);
  const dirBranch = new Map<string, string>();          // worktree dir → branch created there
  const dirItem = new Map<string, string>();            // worktree dir → item it works on (bound subagent's worktree, item branch checked out)
  /** The one item the candidates stand for (a gone item and its absorber are the same item). */
  const one = (xs: Cand[]): string | undefined => (xs.length > 0 && xs.every((x) => x.id === xs[0].id) ? xs[0].id : undefined);
  const itemOfBranch = (br: string) => one(cands.filter((x) => x.branches.includes(br)));
  const itemOfDir = (dir: string): string | undefined => {
    if (dirItem.has(dir)) return dirItem.get(dir);
    const b = dirBranch.get(dir);
    if (b) return one(cands.filter((x) => x.branches.includes(b)));
    return one(cands.filter((x) => x.branches.some((br) => slugRe(br)?.test(basename(dir)))));
  };
  /**
   * Item whose worktree holds a path: the innermost dir explicitly mapped to an item, else the outermost dir linked by
   * branch — only dirs below the repo's parent (worktree roots), so an ancestor named like a slug can't swallow every edit.
   */
  const roots = dirname(cwd).replace(/\/?$/, '/');
  const itemOfPath = (p: string): string | undefined => {
    const dirs: string[] = [];
    for (let d = p; d !== dirname(d); d = dirname(d)) dirs.unshift(d);
    for (const d of [...dirs].reverse()) if (dirItem.has(d)) return dirItem.get(d);
    for (const d of dirs) { if (!d.startsWith(roots)) continue; const id = itemOfDir(d); if (id) return id; }
    return undefined;
  };
  const itemOfRef = (md: string | null | undefined): string | undefined => {
    const ref = backlogRef(md);
    return ref ? drawn(cands.find((x) => x.id === `bl:${ref}` || x.raw === ref)?.id) : undefined; // a spec/plan needs a drawn parent
  };
  const boundTo = new Map<string, string>();            // subagent ref → backlog unit it works on (the first, when several)
  const boundAll = new Map<string, string[]>();         // subagent ref → every backlog unit it works on (a multi-code description)
  const itemsOf = (ref: string): string[] => boundAll.get(ref) ?? [];
  const dirSub = new Map<string, string>();             // isolation worktree → the bound subagent working in it (its items: itemsOf)
  /** A bound subagent's worktree: its (first) item's dir, and the subagent's for crediting all its items. */
  const mapDir = (dir: string, ref: string) => { if (dirItem.has(dir)) return; dirItem.set(dir, boundTo.get(ref)!); dirSub.set(dir, ref); };
  /** Items whose worktree holds a path: the innermost mapped dir (all of a multi-item subagent's), else `itemOfPath`. */
  const itemsAtPath = (p: string): string[] => {
    for (let d = p; d !== dirname(d); d = dirname(d)) {
      if (dirSub.has(d) && dirItem.get(d) === boundTo.get(dirSub.get(d)!)) return itemsOf(dirSub.get(d)!);
      if (dirItem.has(d)) return [dirItem.get(d)!];
    }
    const id = itemOfPath(p);
    return id ? [id] : [];
  };
  /** Items with code edits of their own (spec work-units §3, "built"): item → seq of the first such edit. */
  const built = new Map<string, number>();
  const markBuilt = (ids: string[], s: number) => { for (const id of ids) if (!built.has(id)) built.set(id, s); };
  /** Outcome commands of any agent, one per sub-command: who ran it, where, and the branch it names. */
  /**
   * `branches`: the branches it ships — the named ones plus every branch contained in them (merged earlier into an
   * integration branch). A merge that is not into the main line is not here: it ships nothing (see `contained`).
   */
  const ships: { seq: number; ref: string; o: RocketOutcome; dir: string | null; branches: string[] }[] = [];
  // Merge target (spec work-units §3, "ships"): where a `git merge` lands decides whether it ships.
  const linked = new Set<string>();                     // dirs made by `git worktree add` (any agent)
  const heads = new Map<string, { b: string; prev?: string }>(); // checkout dir → branch it is on (worktree add, checkout, switch)
  /** Receiving branch (or `@<worktree dir>` when it is not known) → branches merged into it: contained, not shipped. */
  const contained = new Map<string, Set<string>>();
  const linkedRoot = (d: string): string | undefined =>
    isolationRoot(d) ?? [...linked].filter((l) => d === l || d.startsWith(l + '/')).sort((a, b) => b.length - a.length)[0];
  /** Branch the checkout holding `d` is on, when the session saw it set (never looks above the worktree / the session cwd). */
  const headAt = (d: string): string | undefined => {
    const stop = linkedRoot(d) ?? (d === cwd || d.startsWith(cwd + '/') ? cwd : undefined);
    for (let a = d; ; a = dirname(a)) {
      if (heads.has(a)) return heads.get(a)!.b;
      if (a === stop || a === dirname(a)) return undefined;
    }
  };
  /**
   * A merge run in `d` lands on the session's main line: the primary checkout (the cwd repo, or a repo below the cwd,
   * that no `git worktree add` made and that is no isolation dir), or any checkout on a base branch (main / master /
   * develop / release/*, or the branch the cwd checkout is on).
   */
  const isMainLine = (d: string | null): boolean => {
    if (!d) return false;
    if (!linkedRoot(d) && (d === cwd || d.startsWith(cwd + '/'))) return true;
    const h = headAt(d);
    return !!h && (BASE_BRANCH.test(h) || h === heads.get(cwd)?.b);
  };
  const keyAt = (d: string) => headAt(d) ?? `@${linkedRoot(d) ?? d}`;
  /** The branches and everything contained in them, each once. */
  const withContained = (names: string[]): string[] => {
    const out: string[] = [];
    const visit = (b: string) => { if (out.includes(b)) return; out.push(b); for (const c of contained.get(b) ?? []) visit(c); };
    for (const n of names) visit(n);
    return out.filter((b) => !b.startsWith('@'));
  };
  const applyMove = (mv: HeadMove) => {
    const cur = heads.get(mv.dir);
    if (mv.how === 'add') linked.add(mv.dir);
    if (mv.branch === '-') { if (cur?.prev) heads.set(mv.dir, { b: cur.prev, prev: cur.b }); else heads.delete(mv.dir); return; }
    if (mv.how === 'new') contained.delete(mv.branch);    // a fresh branch holds none of what an earlier one of that name did
    heads.set(mv.dir, { b: mv.branch, ...(cur ? { prev: cur.b } : {}) });
  };
  /** Dispatched subagents (not item-bound, not SDD build, not research): each one a `task:<ref>` of its segment's idea. */
  const dispatched = new Map<string, { k: number; seq: number; desc: string }>();
  const spawnedRefs = new Set<string>();               // refs main already spawned (a later spawn of one is a resume)
  /** Dispatched subagent ref → files / dirs it wrote (where its work lives: a worktree whose branch ships it). */
  const subDirs = new Map<string, Set<string>>();
  const noteSub = (e: AppEvent, p: string | null | undefined) => {
    if (!p || !isAbsolute(p) || SCRATCH.test(p) || !('agentRef' in e) || !dispatched.has(e.agentRef)) return;
    subDirs.set(e.agentRef, (subDirs.get(e.agentRef) ?? new Set()).add(p));
  };
  const dirHead = new Map<string, string>();            // dir → branch last created / checked out there (any agent)
  const subTrees = new Map<string, Set<string>>();      // bound subagent ref → dirs it edits in (its isolation worktree, else the repo)
  const isRunning = (ref: string) => agents[agentKey(i.sessionId, ref as AgentRef)]?.status === 'running';
  const under = (p: string, d: string) => p === d || p.startsWith(d + '/');
  /**
   * Whether an edit is a backlog item's work, decided when it happens (spec work-units §3): a bound subagent's own edit,
   * an edit inside an item's worktree, or main editing in the tree a bound subagent is editing in while it runs.
   */
  const ownedSegs = new Set<number>();                  // idea segments in which item work happened
  const implicit = new Set<number>();                   // idea segments opened by work, not by a brainstorming
  const itemWork = (e: AppEvent, path?: string): boolean => {
    const owned = itemWorkAt(e, path);
    if (owned) ownedSegs.add(k);
    return owned;
  };
  const itemWorkAt = (e: AppEvent, path?: string): boolean => {
    const bound = 'agentRef' in e ? boundTo.get(e.agentRef) ?? (dispatched.has(e.agentRef) ? `task:${e.agentRef}` : undefined) : undefined;
    if (bound) {
      const ref = (e as { agentRef: string }).agentRef;
      const tree = path ? isolationRoot(path) ?? (under(path, cwd) ? cwd : undefined) : undefined;
      if (tree) subTrees.set(ref, (subTrees.get(ref) ?? new Set()).add(tree));
      markBuilt(itemsOf(ref), e.seq);
      return true;
    }
    if (!path) return false;
    const at = itemsAtPath(path);
    if (at.length) { markBuilt(at, e.seq); return true; }
    const helping = [...subTrees].filter(([ref, ds]) => isRunning(ref) && [...ds].some((d) => under(path, d))).map(([ref]) => ref);
    for (const ref of helping) markBuilt(itemsOf(ref), e.seq);
    return helping.length > 0;
  };
  /** A pathless edit counts only inside the repo or a worktree the session knows (not e.g. ~/.claude memory files). */
  const inRepo = (p: string) => under(p, cwd) || !!isolationRoot(p) || [...dirBranch.keys(), ...dirItem.keys()].some((d) => under(p, d));
  /** A written file may be code: inside the repo / a known worktree (a directory prefix above one may reach it), not a backlog. */
  const reaches = (t: EditTarget) => !BACKLOG_DIR.test(t.exact ? dirname(t.path) : t.path) && !(t.exact && isDoc(t.path))
    && (inRepo(t.path) || (!t.exact && [cwd, ...dirBranch.keys(), ...dirItem.keys()].some((d) => d.startsWith(t.path))));
  /**
   * Where an in-place Bash edit is code work, else undefined (spec session-line §4): its files when they can be told —
   * memory files, scratch, backlogs and anything else outside the repo are not code — else the dir its sub-command ran in.
   */
  const codeLoc = (edits: BashEdit[], base: string): string | undefined => {
    for (const ed of edits) {
      const at = ed.at ?? base;
      if (!ed.targets) { if (inRepo(at)) return at; continue; }
      const hit = ed.targets.find(reaches);
      if (hit) return inRepo(at) ? at : hit.exact ? dirname(hit.path) : hit.path;
    }
    return undefined;
  };
  /** Nothing bound: main's edit is the Now item's when there is exactly one on the backlog (spec work-units §3). */
  const nowItemOf = (e: AppEvent): string | undefined =>
    boundTo.size ? undefined : one(items.filter((x) => x.item.section === 'now' && !x.item.checked && x.seq <= e.seq));
  /**
   * The one item a description is most like (>= 0.5); ties bind to none. Like nothing in a file with remembered units
   * (a line that took over several items is like none of them): the one item whose text names the description's code
   * (`TASK-133 doc html` → "TASK-107 · TASK-133 → PR").
   */
  const itemOfDesc = (d: string): string | undefined => {
    let best: Cand[] = [], top = 0.5;
    for (const x of cands) {
      const sc = Math.max(...x.texts.map((t) => similarity(d, t)));
      if (sc > top) { best = [x]; top = sc; } else if (sc === top) best.push(x);
    }
    if (best.length) return one(best);
    const code = LEAD_CODE.exec(d)?.[0].toLowerCase();
    return code ? one(cands.filter((x) => remembered.has(x.path) && x.texts.some((t) => tokensOf(t).has(code)))) : undefined;
  };
  /**
   * Items a description works on: one per code when it names several and each is named by exactly one item
   * (`Stage cluster TASK-357/366/367`), else `itemOfDesc`'s single best.
   */
  const itemsOfDesc = (d: string): string[] => {
    const codes = codesIn(d);
    if (codes.length >= 2) {
      const per = codes.map((c) => one(cands.filter((x) => x.texts.some((t) => codesIn(t).includes(c)))));
      if (per.every(Boolean)) return [...new Set(per as string[])];
    }
    const id = itemOfDesc(d);
    return id ? [id] : [];
  };
  // Implicit ideas: once the current idea is shipped (outcome command) or finished, the next real work opens a new
  // idea titled by the last substantive user message — sessions often skip re-invoking brainstorming.
  let closed = false;
  let pendingTitle: string | null = null;
  const openIdea = (title: string | null, e: AppEvent) => {
    k++;
    brainstormSeqs.push(e.seq);
    put({ id: `idea:${k}`, kind: 'idea', title: short(title ?? t('line.idea', { n: k })), parentId: null, rootId: `idea:${k}`,
      station: 'brainstorm', state: 'waiting', since: e.at }, e.seq);
    lastUser = null;
    lastLifecycle = 'brainstorm';
    closed = false;
    pendingTitle = null;
  };
  // Only when the user asked for something since (a build step or a housekeeping write alone never opens an idea).
  const work = (e: AppEvent) => { if (closed && pendingTitle) { openIdea(pendingTitle, e); implicit.add(k); } };
  const onWrite = (p: string, e: AppEvent) => {
    if (SPEC_PATH.test(p)) {
      if (units.has(`spec:${p}`)) return;
      const link = itemOfRef(i.files[p]);
      if (!link) { work(e); if (k === 0) ensureIdea0(e); }
      const title = h1(i.files[p]) ?? basename(p, '.md');
      const parent = link ?? `idea:${k}`;
      put({ id: `spec:${p}`, kind: 'spec', title, parentId: parent, rootId: parent, station: 'spec', state: 'waiting', since: e.at, path: p }, e.seq);
      segOf.set(`spec:${p}`, k);
    } else if (PLAN_PATH.test(p)) {
      if (plans.some((x) => x.path === p)) return;
      const link = itemOfRef(i.files[p]) ?? drawn(itemOfDir(worktreeOf(p)));
      if (!link) { work(e); if (k === 0) ensureIdea0(e); }
      plans.push({ path: p, k, seq: e.seq, link });
    } else if (p.startsWith(cwd + '/') && !isDocPath(p.slice(cwd.length + 1)) && !BACKLOG_DIR.test(p)) onCode(e, p);
  };
  const onCode = (e: AppEvent, path?: string) => {
    if (itemWork(e, path)) return;
    work(e);
    codeSeqs.push(e.seq);
    if (boundedEdit.has(k)) return;
    const item = nowItemOf(e);
    if (k === 0 && !item) ensureIdea0(e);
    boundedEdit.set(k, { at: e.at, seq: e.seq, path, ...(item ? { item } : {}) });
  };

  for (const e of i.events) {
    agents = applyAgentEvent(agents, e);
    if (e.t === 'session.reviewed') { userSeq = e.seq; continue; }
    if (e.t === 'message.user') {
      userSeq = e.seq;
      if (e.text.trim().length >= 12) { lastUser = e.text; if (closed) pendingTitle = e.text; }
      continue;
    }
    if (e.t === 'agent.spawned' && e.parentRef === 'main') {
      // A re-spawn of a known ref is that subagent resumed (SendMessage): same unit, back to active — no new work, no new idea.
      if (spawnedRefs.has(e.agentRef)) continue;
      spawnedRefs.add(e.agentRef);
      const ids = itemsOfDesc(e.description);
      if (ids.length) { boundTo.set(e.agentRef, ids[0]); boundAll.set(e.agentRef, ids); } // the item's work, not a new idea
      else if (!BUILD_DESC.test(e.description) && (REVIEWER.test(e.kind) || /^(?:code\s+)?review\b/i.test(e.description))) reviews.push(e.seq);   // a review of main's work, not work of its own
      else if (!BUILD_DESC.test(e.description)) {
        work(e);
        // Giving work to a subagent splits the idea: the subagent's own task at implement (re-dispatch keeps its ref).
        if (!RESEARCH_KINDS.has(e.kind) && !dispatched.has(e.agentRef)) { if (k === 0) ensureIdea0(e); dispatched.set(e.agentRef, { k, seq: e.seq, desc: e.description }); }
      }
      continue;
    }
    if (e.t === 'interaction.raised' && e.interaction.sessionId === i.sessionId) { pending.add(e.interaction.id); continue; }
    if (e.t === 'interaction.resolved') { pending.delete(e.interaction.id); continue; }
    if (e.t === 'message.assistant') { if (e.agentRef === 'main') said = e; continue; }
    if (e.t !== 'tool.called') continue;
    const raw = (e.input ?? {}) as Record<string, unknown>;
    const inp = e.name === 'Bash' && typeof raw.command === 'string' ? { ...raw, command: unwrapRtk(raw.command) } : raw;
    if (e.name === 'Skill' && typeof inp.skill === 'string') {
      if (inp.skill.startsWith('superpowers:')) superpowers = true;
      if (e.agentRef !== 'main') continue;
      if (BRAINSTORM.test(inp.skill)) {
        const args = typeof inp.args === 'string' && inp.args.trim() ? inp.args.trim() : null;
        openIdea(args ?? lastUser, e); // lastUser is reset inside: a later idea must not reuse this message as its title
      } else if (WRITING_PLANS.test(inp.skill)) lastLifecycle = 'plans';
      else if (FINISHING.test(inp.skill)) { finishes.push(e.seq); lastLifecycle = 'finish'; closed = true; pendingTitle = null; }
      else if (/subagent-driven-development|executing-plans/.test(inp.skill)) lastLifecycle = 'build';
      else if (REVIEW_SKILL.test(inp.skill)) reviews.push(e.seq);
      continue;
    }
    if (EDIT_TOOLS.has(e.name) && typeof inp.file_path === 'string') {
      const bound = boundTo.get(e.agentRef), r = isolationRoot(inp.file_path);
      if (bound && r) mapDir(r, e.agentRef);              // the subagent's isolation worktree is its item's
      noteSub(e, inp.file_path);
      // Only a Write authors a spec/plan; editing an existing one is a doc touch — no unit, no generic task.
      if (e.name !== 'Write' && isDoc(inp.file_path)) continue;
      onWrite(inp.file_path, e);
      continue;
    }
    if (e.name === 'Bash' && typeof inp.command === 'string') {
      const shell = shells.get(e.agentRef) ?? resolve(i.cwd);
      // Outcome first: `git commit && git merge` ships the current idea, it doesn't start a new one. A merge ships only
      // into the main line; into another worktree / integration branch it is recorded as contained there, and ships
      // when that branch does (push -u / PR ⇒ pr, merged into the main line ⇒ merged).
      let shipped: RocketOutcome | null = null, parsed = false;
      if (/\bgit\b/.test(inp.command) || outcomeOf(inp.command)) {
        const norm = (b: string) => b.replace(/^origin\//, '');
        for (const st of shellSteps(unrollLoops(inp.command), shell).steps) {
          const mv = headMove(st.seg, st.cwd);
          if (mv) applyMove(mv);
          const o = outcomeOf(st.seg);
          if (!o) continue;
          parsed = true;
          const c = /^\s*(?:(?:do|then|else|\{)\s+)?git\s+-C\s+("[^"]*"|'[^']*'|\S+)/.exec(st.seg)?.[1];
          const cd = c ? unquote(c) : null;
          const dir = cd === null ? st.cwd : cd.includes('$') || cd.startsWith('~') ? null : st.cwd ? resolve(st.cwd, cd) : isAbsolute(cd) ? cd : null;
          let names = o === 'released' ? [] : branchesOf(st.seg, o).map(norm);
          if (o === 'merged' && !isMainLine(dir)) {
            if (dir) { const k = keyAt(dir); const set = contained.get(k) ?? new Set<string>(); for (const b of names) if (!b.includes('$') && b !== 'HEAD' && b !== k) set.add(b); contained.set(k, set); }
            continue;
          }
          if (o === 'pr') {
            // The branch a PR / first push is for: named (`push -u <remote> <br>`, `gh pr create --head <br>`), else the checkout's own.
            const gh = /--head[=\s]+("[^"]*"|'[^']*'|[^\s;&|]+)/.exec(st.seg)?.[1];
            const own = dir ? headAt(dir) : undefined;
            if (gh && /^\s*(?:(?:do|then|else|\{)\s+)?gh\b/.test(st.seg)) names = [norm(unquote(gh).split(':').pop()!)];
            names = names.map((b) => (b === 'HEAD' && own ? own : b));
            if (!names.length && own && !BASE_BRANCH.test(own)) names = [own];
            // What was merged here before the branch had a name the session saw.
            if (dir && linkedRoot(dir) && names.length) for (const b of contained.get(`@${linkedRoot(dir)}`) ?? []) contained.set(names[0], (contained.get(names[0]) ?? new Set<string>()).add(b));
          }
          ships.push({ seq: e.seq, ref: e.agentRef, o, dir, branches: withContained(names) });
          if (!shipped || RANK[o] > RANK[shipped]) shipped = o;
        }
        if (!parsed) shipped = outcomeOf(inp.command);
      }
      if (e.agentRef === 'main') for (const st of shellSteps(inp.command, shell).steps) {
        const m = /^\s*(?:(?:do|then|else|\{)\s+)?git\s+(?:-C\s+("[^"]*"|'[^']*'|\S+)\s+)?commit\b/.exec(st.seg);
        if (!m) continue;
        const cd = m[1] ? unquote(m[1]) : null;
        const dir = cd === null ? st.cwd : cd.includes('$') || cd.startsWith('~') ? null : st.cwd ? resolve(st.cwd, cd) : isAbsolute(cd) ? cd : null;
        const h = dir ? headAt(dir) : undefined;
        if (isMainLine(dir) && (h === undefined || BASE_BRANCH.test(h))) mainCommits.push(e.seq);
      }
      if (e.agentRef === 'main' && shipped) { outcomes.push({ seq: e.seq, o: shipped, cmd: inp.command }); closed = true; pendingTitle = null; }
      const base = nextShellCwd(inp.command, shell);
      const w = bashWrites(inp.command, cwd, shell);
      const bound = boundTo.get(e.agentRef);
      const at = shellSteps(inp.command, shell).steps.filter((x): x is { seg: string; cwd: string } => x.cwd !== null);
      for (const [dir, br, how] of at.flatMap((x) => branchDirs(x.seg, x.cwd))) {
        dirBranch.set(dir, br);
        dirHead.set(dir, br);
        const it = itemOfBranch(br);
        if (it) dirItem.set(dir, it);
        else if (how === 'add' && bound) mapDir(dir, e.agentRef);
      }
      for (const [dir, br] of at.flatMap((x) => checkouts(x.seg, x.cwd))) { dirHead.set(dir, br); const it = itemOfBranch(br); if (it) dirItem.set(dir, it); }
      if (bound) for (const p of [...at.map((x) => x.cwd), base, ...w.paths]) { const r = isolationRoot(p); if (r) mapDir(r, e.agentRef); }
      for (const p of w.paths) noteSub(e, p);
      for (const ed of w.edits) for (const t of ed.targets ?? [{ path: ed.at ?? base ?? '', exact: false }]) noteSub(e, t.path);
      // after the mapping: a write in a worktree this command made is its item's; an append to a spec/plan is a doc touch
      for (const p of w.paths) if (!isDoc(p) || w.authored.includes(p)) onWrite(p, e);
      const loc = codeLoc(w.edits, base);                 // no visible path: the shell dir of that sub-command is the edit location
      if (loc) onCode(e, loc);
      if (base) shells.set(e.agentRef, base);
    }
  }

  const kAt = (s: number) => brainstormSeqs.filter((b) => b <= s).length;
  const mainRunning = agents[agentKey(i.sessionId, 'main')]?.status === 'running';
  const specs = () => [...units.values()].filter((x) => x.kind === 'spec');

  // Plans (luật 4): parent via **Spec:**, else the backlog item it links to (**Backlog:** / worktree branch),
  // else latest spec of the segment, else the idea.
  for (const p of plans) {
    const md = i.files[p.path];
    const ref = specRef(md);
    const bySpec = ref ? specs().find((s) => s.path === ref || s.path!.endsWith('/' + ref)) : undefined;
    const segSpec = p.link ? undefined : specs().filter((s) => segOf.get(s.id) === p.k && seqOf.get(s.id)! < p.seq).at(-1);
    const parent = bySpec ?? segSpec;
    const parentId = parent?.id ?? p.link ?? `idea:${p.k}`;
    const rootId = parent?.rootId ?? p.link ?? `idea:${p.k}`;
    put({ id: `plan:${p.path}`, kind: 'plan', title: h1(md) ?? basename(p.path, '.md'), parentId, rootId, station: 'planned', state: 'waiting', since: null, path: p.path }, p.seq);
    segOf.set(`plan:${p.path}`, parent ? segOf.get(parent.id)! : p.k);
  }

  // Build (luật 5–7): one deriveWorkflow per ledger over its own event segment.
  const ledgers = [...i.ledgers].sort((a, b) => a.firstSeq - b.firstSeq);
  let warning: string | null = null;
  let buildingRecent: string[] | null = null;
  const rocketBuiltAt = new Map<string, number>();
  ledgers.forEach((L, j) => {
    let plan = [...units.values()].find((x) => x.kind === 'plan' && (x.path === L.planPath || basename(x.path!, '.md') === basename(L.dir)));
    if (!plan) {
      const pk = kAt(L.firstSeq);
      const path = L.planPath ?? `${L.dir}.md`;
      const link = itemOfRef(i.files[path]) ?? drawn(itemOfDir(worktreeOf(path))) ?? drawn(itemOfDir(L.dir.replace(/\/\.superpowers\/sdd\/[^/]+$/, '')));
      if (!link && pk === 0 && !units.has('idea:0')) put(idea0(null), L.firstSeq);
      const parent = link ?? `idea:${pk}`;
      plan = put({ id: `plan:${path}`, kind: 'plan', title: h1(i.files[path]) ?? basename(path, '.md'), parentId: parent, rootId: parent,
        station: 'planned', state: 'waiting', since: null, path }, L.firstSeq);
      segOf.set(plan.id, pk);
    }
    const end = Math.min(ledgers[j + 1]?.firstSeq ?? Infinity, brainstormSeqs.find((b) => b > L.firstSeq) ?? Infinity);
    const seg = i.events.filter((e) => e.seq >= L.firstSeq && e.seq < end);
    const wf = deriveWorkflow({ sessionId: i.sessionId, ledgerDir: L.dir, planPath: L.planPath, planMd: plan.path ? i.files[plan.path] ?? null : null,
      ledgerMd: L.md, events: seg, now: i.now });
    let tasks: LineUnit[];
    if (L.md === null && L.gone) {
      tasks = (i.prev?.units ?? []).filter((x) => x.kind === 'task' && x.parentId === plan!.id)
        .map((x) => ({ ...x, station: 'assemble' as const, state: 'done' as const, since: null }));
    } else {
      if (L.md === null) warning = wf.warning;
      tasks = wf.tasks.map((t) => ({
        id: `task:${plan!.path}#${t.n}`, kind: 'task' as const, title: t.title, parentId: plan!.id, rootId: plan!.rootId,
        station: STATION_OF[t.station], state: t.station === 'done' ? 'done' as const : t.active ? 'active' as const : 'waiting' as const,
        since: t.since, lines: t.lines, fixRounds: t.fixRounds,
      }));
    }
    for (const t of tasks) { put(t, L.firstSeq); segOf.set(t.id, segOf.get(plan.id)!); }
    const doneCount = tasks.filter((t) => t.state === 'done').length;
    put({ ...plan, station: 'planned', state: 'done', total: tasks.length, doneCount }, seqOf.get(plan.id)!);
    const allDone = (tasks.length > 0 && doneCount === tasks.length) || L.gone;
    // The final review may start before every task is closed (the controller folds a task into it): the rocket is at Final then.
    if (!allDone && wf.final === 'none') { buildingRecent = wf.recent; return; }
    const finished = wf.final === 'done' || finishes.some((f) => f > L.firstSeq && f < end);
    const descOf = new Map<string, string>();
    let built = L.firstSeq;
    for (const e of seg) {
      if (e.t === 'agent.spawned') { descOf.set(e.agentRef, e.description); if (BUILD_DESC.test(e.description)) built = e.seq; }
      else if (e.t === 'agent.finished') { if (BUILD_DESC.test(descOf.get(e.agentRef) ?? '')) built = e.seq; }
      else if (e.t === 'tool.called' && e.name === 'Bash' && e.agentRef === 'main' && typeof (e.input as Record<string, unknown> | undefined)?.command === 'string'
        && BUILD_CMD.test((e.input as { command: string }).command)) built = e.seq;
    }
    const rid = `rocket:${plan.path}`;
    put({ id: rid, kind: 'rocket', title: plan.title, parentId: plan.id, rootId: plan.rootId, station: finished ? 'finish' : 'final',
      state: wf.finalActive ? 'active' : 'waiting', since: null, total: tasks.length, doneCount }, L.firstSeq);
    segOf.set(rid, segOf.get(plan.id)!);
    rocketBuiltAt.set(rid, built);
  });

  // Tracked work (sources §2.3): Claude's own todos are tasks of the idea they appeared in. The line reads no PM tool:
  // MCP calls are ordinary tool calls — no unit, no station (removed 2026-10-01).
  const ownerIdea = (seq: number, at: string) => {
    const kk = kAt(seq);
    if (kk === 0) {
      if (!units.has('idea:0')) put(idea0(at), seq);
      else seqOf.set('idea:0', Math.min(seqOf.get('idea:0')!, seq));
    }
    return `idea:${kk}`;
  };
  const running = (st: 'active' | 'waiting') => (mainRunning ? st : 'waiting');
  const tracked = new Set<string>();                    // idea ids that own at least one todo task
  // Claude's own todos mirror the ledger in an SDD build: an idea that owns plan tasks keeps only those.
  const ledgerSegs = new Set([...units.values()].filter((x) => x.kind === 'task' && /^task:(?!todo:|task:|idea:).+#\d+$/.test(x.id)).map((x) => segOf.get(x.id)));
  for (const t of todosOf(i.events, kAt)) {
    if (ledgerSegs.has(kAt(t.firstSeq))) continue;
    const idea = ownerIdea(t.firstSeq, t.at);
    const station: LineStation = t.status === 'completed' ? 'assemble' : t.status === 'in_progress' ? 'implement' : 'queued';
    const n = t.key.startsWith('task:') ? Number(t.key.slice(5)) : Number(t.key.split(':')[2]) + 1;
    put({ id: `task:${t.key}`, kind: 'task', tag: `#${n}`, title: short(t.title), parentId: idea, rootId: idea, station,
      state: t.status === 'completed' ? 'done' : t.status === 'in_progress' ? running('active') : 'waiting', since: null }, t.firstSeq);
    tracked.add(idea);
  }

  // Dispatched subagents: S1…Sn of their segment, under the segment's backlog root when it has one, else its idea.
  // A segment an SDD ledger builds keeps only its plan tasks.
  const subSegs = new Map<number, string[]>();          // segment → its sub task ids
  for (const [ref, d] of dispatched) {
    if (ledgerSegs.has(d.k)) continue;
    const ids = subSegs.get(d.k) ?? [];
    const roots = new Set([...units.values()].filter((x) => segOf.get(x.id) === d.k && x.parentId?.startsWith('bl:')).map((x) => x.parentId!));
    const root = boundedEdit.get(d.k)?.item ?? (roots.size === 1 ? [...roots][0] : `idea:${d.k}`);
    const id = `task:${ref}`;
    put({ id, kind: 'task', tag: `S${ids.length + 1}`, title: short(d.desc || ref), parentId: root, rootId: root, station: 'implement',
      state: isRunning(ref) ? 'active' : 'waiting', since: null }, d.seq);
    segOf.set(id, d.k);
    subSegs.set(d.k, [...ids, id]);
  }
  const isSub = (id: string) => /^task:sub:/.test(id);

  // Built items ship (spec work-units §3): a pr / release command run by the item's subagent or in its worktree, and any
  // merge into the main line / push -u / PR naming a branch that maps to the item (item text, a worktree's branch) or holding
  // it (the item's branch was merged into that integration branch); a release ships every item merged since the last one.
  // A merge anywhere else — the item's own worktree, a batch / temp branch — ships nothing (see `contained`).
  /** Rocket/unit id → seqs of the `pr` commands credited to it (spec ci-status §2): the ci-tracker finds their PRs. */
  const prSeqsOf = new Map<string, Set<number>>();
  const notePr = (id: string, seq: number) => { const s = prSeqsOf.get(id) ?? new Set<number>(); s.add(seq); prSeqsOf.set(id, s); };
  const prSeqs = (id: string): { prSeqs?: number[] } => { const s = prSeqsOf.get(id); return s?.size ? { prSeqs: [...s].sort((a, b) => a - b) } : {}; };
  const shipped = new Map<string, RocketOutcome>();
  const itemMerged = new Map<string, number>();
  let itemRelease = -1;
  const itemsOfBranch = (name: string): string[] => {
    const br = name.replace(/^origin\//, '');            // a remote-tracking ref names the same branch
    if (br.includes('$') || br === 'HEAD') return [];
    const out = new Set<string>();
    const it = itemOfBranch(br);
    if (it) out.add(it);
    const re = slugRe(br);
    for (const d of new Set([...dirItem.keys(), ...dirSub.keys()])) {
      if (dirBranch.get(d) === br || (!dirBranch.has(d) && re?.test(basename(d)))) for (const id of itemsAtPath(d)) out.add(id);
    }
    return [...out];
  };
  for (const sh of ships) {
    const ids = new Set(sh.branches.flatMap(itemsOfBranch));
    if (sh.o !== 'merged') for (const id of [...itemsOf(sh.ref), ...(sh.dir ? itemsAtPath(sh.dir) : [])]) ids.add(id);
    for (const id of ids) {
      if (!(built.get(id)! < sh.seq)) continue;
      if (sh.o === 'pr') notePr(id, sh.seq);
      if (!shipped.has(id) || RANK[shipped.get(id)!] < RANK[sh.o]) shipped.set(id, sh.o);
      if (sh.o === 'merged') itemMerged.set(id, sh.seq);
    }
    if (sh.o === 'released') {
      for (const [id, at] of itemMerged) if (at > itemRelease && at <= sh.seq) shipped.set(id, 'released');
      itemRelease = sh.seq;
    }
  }

  // Backlog items (spec work-units §3): one unit each, consumed (done, not drawn) once a spec/plan hangs off it;
  // a bound subagent puts it at implement, active while it runs. Put last so the state pass leaves them alone.
  const finished = isFinished;
  const itemUnits = items.map((x): [BlItem, LineUnit] => {
    const it = x.item;
    const base = { id: x.id, title: short(plain(it.text)), parentId: null, rootId: x.id, since: null, path: x.path, ...(x.copies.length ? { copies: x.copies } : {}) };
    const subs = [...boundAll].filter(([, ids]) => ids.includes(x.id)).map(([ref]) => ref);
    // A ticked item is finished wherever it sits; a bound subagent holds the item at implement while it runs; once its
    // work made code edits the item waits at implement ("built, waiting to ship") until an outcome ships it (no rule reads the item's text).
    const ship = built.has(x.id) ? shipped.get(x.id) : undefined;
    const u: LineUnit = finished(it) ? { ...base, kind: 'rocket', station: 'delivered', state: 'done', outcome: 'done' }
      : subs.some(isRunning) ? { ...base, kind: 'task', station: 'implement', state: 'active' }
        : ship ? { ...base, kind: 'rocket', station: 'delivered', state: 'done', outcome: ship, ...prSeqs(x.id) }
          : built.has(x.id) ? { ...base, kind: 'task', station: 'implement', state: 'waiting' }
            : it.section === 'now' ? { ...base, kind: 'task', station: 'implement', state: boundTo.size ? 'waiting' : running('active') }
              : it.section === 'ready' ? { ...base, kind: 'plan', station: 'planned', state: 'waiting' }
                : { ...base, kind: 'idea', station: 'brainstorm', state: 'waiting' };
    return [x, u];
  });
  // Consumed (checked once every unit is in): the children carry the line; a Done item keeps its kind, no outcome of its own.
  const consumed = ([x, u]: [BlItem, LineUnit]): LineUnit => (![...units.values()].some((c) => c.parentId === x.id && !isTracked(c.id)) ? u
    : finished(x.item) ? { id: u.id, title: u.title, parentId: null, rootId: u.rootId, since: null, path: u.path, ...(u.copies ? { copies: u.copies } : {}),
      kind: 'rocket', station: 'delivered', state: 'done' } : { ...u, state: 'done' });

  const isTracked = (id: string) => /^task:(?:todo|task):/.test(id);
  // Bounded ideas (luật 6): main's own edits of a segment (item work never lands here, see `itemWork`); under the one
  // Now item when nothing is bound (its unit is then consumed by this task), else under the segment's idea.
  for (const [bk, at] of boundedEdit) {
    const hasOutput = [...units.values()].some((x) => segOf.get(x.id) === bk && x.kind !== 'idea' && !isTracked(x.id) && !isSub(x.id));
    if (hasOutput) continue;
    if (!at.item && tracked.has(`idea:${bk}`)) { rocketBuiltAt.set(`task:idea:${bk}`, at.seq); continue; } // tracked tasks replace the generic one; the rocket stays
    const owner = at.item ? { id: at.item, title: short(plain(items.find((x) => x.id === at.item)!.item.text)) } : units.get(`idea:${bk}`)!;
    put({ id: `task:idea:${bk}`, kind: 'task', title: owner.title, parentId: owner.id, rootId: owner.id, station: 'implement',
      state: 'waiting', since: at.at }, at.seq);
    segOf.set(`task:idea:${bk}`, bk);
    rocketBuiltAt.set(`task:idea:${bk}`, at.seq);
  }

  // A segment whose work went to dispatched subagents ships like a bounded one: its rocket is rocket:idea:<k>.
  for (const [sk, ids] of subSegs) {
    const output = [...units.values()].some((x) => segOf.get(x.id) === sk && x.kind !== 'idea' && !isTracked(x.id) && !isSub(x.id) && !x.id.startsWith('task:idea:'));
    if (output || rocketBuiltAt.has(`task:idea:${sk}`)) continue;
    rocketBuiltAt.set(`task:idea:${sk}`, Math.min(...ids.map((id) => seqOf.get(id)!)));
  }

  // Outcomes (luật 8, R4): a command applies to its own idea segment; oldest candidate without an outcome, else oldest weaker one.
  const outcomeOfUnit = new Map<string, RocketOutcome>();
  const mergedAt = new Map<string, number>();           // plan rocket id → seq of the command that merged it
  let lastRelease = -1;
  const isPlanRocket = (id: string) => units.get(id)?.kind === 'rocket' && units.get(units.get(id)!.parentId ?? '')?.kind === 'plan';
  const setOutcome = (id: string, o: RocketOutcome, seq: number) => { if (o === 'pr') notePr(id, seq); outcomeOfUnit.set(id, o); };
  /** Branch fallback: credit the newest unreleased plan rocket whose worktree dir matches the branch slug, plus bounded tasks edited inside that worktree. */
  const creditByBranch = (cmd: string, o: RocketOutcome, seq: number): boolean => {
    // Every branch the command ships (contained ones too); a command the steps could not read: the first one it names.
    const mine = ships.filter((sh) => sh.seq === seq && sh.ref === 'main' && sh.o === o);
    const brs = mine.length ? [...new Set(mine.flatMap((sh) => sh.branches))] : [branchOf(cmd, o)].filter((b): b is string => !!b);
    return brs.map((br) => creditBranch(br, o, seq)).some(Boolean);
  };
  const creditBranch = (br: string, o: RocketOutcome, seq: number): boolean => {
    const re = slugRe(br);
    if (!re) return false;
    const hit = [...rocketBuiltAt.entries()].filter(([id, b]) => b < seq && isPlanRocket(id) && outcomeOfUnit.get(id) !== 'released'
      && re.test(basename(worktreeOf(units.get(units.get(id)!.parentId!)?.path ?? '')))).sort((x, y) => y[1] - x[1])[0];
    if (!hit) return false;
    const stronger = (id: string) => !outcomeOfUnit.has(id) || RANK[outcomeOfUnit.get(id)!] < RANK[o];
    const W = worktreeOf(units.get(units.get(hit[0])!.parentId!)!.path!);
    const credit = (id: string) => { if (o === 'pr') notePr(id, seq); if (stronger(id)) { setOutcome(id, o, seq); if (o === 'merged') mergedAt.set(id, seq); } };
    credit(hit[0]);
    for (const [id, b] of rocketBuiltAt) {
      const kb = /^task:idea:(\d+)$/.exec(id);
      const edit = kb ? boundedEdit.get(Number(kb[1])) : undefined;
      if (edit?.path && b < seq && (edit.path === W || edit.path.startsWith(W + '/'))) credit(id);
    }
    return true;
  };
  const segOfId = (id: string) => (id.startsWith('task:idea:') ? Number(id.slice(10)) : segOf.get(id));
  /**
   * Whether a dispatched subagent's work lives in the worktree of `br` (merged / pushed from `mergeDir`): a dir it wrote in,
   * or an ancestor of one, has `br` checked out (`git worktree add W -b br`, `checkout [-b] br`), or — no branch known
   * there — is a worktree root (isolation dir, sibling of the merging checkout / of the session cwd, child of the cwd)
   * named like the branch's slug. The merging checkout itself and the cwd's ancestors never match (main-checkout edits
   * ship with their segment).
   */
  const subWorkedOn = (ref: string, br: string, mergeDir: string | null): boolean => {
    const md = mergeDir ?? cwd;
    const re = slugRe(br);
    for (const p of subDirs.get(ref) ?? []) {
      for (let a = p; a !== dirname(a); a = dirname(a)) {
        if (under(md, a) || under(cwd, a) || under(a, md)) break;
        const head = dirHead.get(a);
        if (head !== undefined) { if (head === br) return true; continue; }
        const root = isolationRoot(a) === a || dirname(a) === dirname(md) || dirname(a) === dirname(cwd) || dirname(a) === cwd;
        if (root && re?.test(basename(a))) return true;
      }
    }
    return false;
  };
  /** A merge / push of a dispatched subagent's worktree branch by main ships its segment (rocket:idea:<k>), in any later segment too. */
  const creditSubs = (seq: number): boolean => {
    let hit = false;
    for (const sh of ships) {
      if (sh.seq !== seq || sh.ref !== 'main' || (sh.o !== 'merged' && sh.o !== 'pr')) continue;
      for (const name of sh.branches) {
        const br = name.replace(/^origin\//, '');
        if (br.includes('$') || br === 'HEAD') continue;
        for (const [ref, d] of dispatched) {
          if (ledgerSegs.has(d.k) || d.seq >= seq || !subWorkedOn(ref, br, sh.dir)) continue;
          const id = `task:idea:${d.k}`;
          hit = true;
          if (!rocketBuiltAt.has(id)) rocketBuiltAt.set(id, Math.min(...(subSegs.get(d.k) ?? [`task:${ref}`]).map((x) => seqOf.get(x) ?? d.seq)));
          if (sh.o === 'pr') notePr(id, seq);
          if (!outcomeOfUnit.has(id) || RANK[outcomeOfUnit.get(id)!] < RANK[sh.o]) { setOutcome(id, sh.o, seq); if (sh.o === 'merged') mergedAt.set(id, seq); }
        }
      }
    }
    return hit;
  };
  for (const o of outcomes) {
    const bySub = creditSubs(o.seq);
    const seg = kAt(o.seq);
    const cands = [...rocketBuiltAt.entries()].filter(([id, b]) => b < o.seq && segOfId(id) === seg).sort((a, b) => a[1] - b[1]);
    const target = cands.find(([id]) => !outcomeOfUnit.has(id)) ?? cands.find(([id]) => RANK[outcomeOfUnit.get(id)!] < RANK[o.o]);
    if (o.o === 'pr') { const t = target ?? cands.at(-1); if (t) notePr(t[0], o.seq); } // every PR command of the segment, even one that ships nothing new
    // R4 relaxation: a segment target that is not a plan rocket (or none) does not stop the command crediting a rocket by branch.
    const own = target && isPlanRocket(target[0]);
    if (o.o === 'released') {
      creditByBranch(o.cmd, 'merged', o.seq) || creditByBranch(o.cmd, 'pr', o.seq); // chained `git merge … && pnpm release:local`
      if (target) setOutcome(target[0], o.o, o.seq);
      for (const [id, at] of mergedAt) if (at > lastRelease) outcomeOfUnit.set(id, 'released'); // a release ships everything merged since the last one
      lastRelease = o.seq;
      continue;
    }
    if (own) { setOutcome(target[0], o.o, o.seq); continue; }
    // A merge credited by branch (plan rocket or a subagent's worktree) ships that work, not the segment's own candidate.
    if (!creditByBranch(o.cmd, o.o, o.seq) && !bySub && target) setOutcome(target[0], o.o, o.seq);
  }
  // Committed on the main line (no merge / PR / release in the session): the bounded idea is delivered as kept.
  for (const c of mainCommits) {
    const id = `task:idea:${kAt(c)}`, built = rocketBuiltAt.get(id);
    if (built !== undefined && built < c && !outcomeOfUnit.has(id)) setOutcome(id, 'kept', c);
  }
  // A bounded task under review: reviewed after its first edit ⇒ review; edited again after the last review ⇒ fix.
  for (const [bk, at] of boundedEdit) {
    const t = units.get(`task:idea:${bk}`);
    const last = reviews.filter((r) => r > at.seq && kAt(r) === bk).at(-1);
    if (t?.kind === 'task' && last !== undefined) t.station = codeSeqs.some((c) => c > last && kAt(c) === bk) ? 'fix' : 'review';
  }
  for (const [id, built] of rocketBuiltAt) {
    const u = units.get(id) ?? (() => {                 // tracked idea: no generic task, the rocket comes straight from the idea
      const idea = units.get(`idea:${id.slice(10)}`)!;
      return { id, kind: 'task' as const, title: idea.title, parentId: idea.id, rootId: idea.id, station: 'implement' as const, state: 'waiting' as const, since: null };
    })();
    let out = outcomeOfUnit.get(id);
    if (!out && u.kind === 'rocket' && u.station === 'finish' && brainstormSeqs.some((b) => b > built)) out = 'kept';
    if (!out) continue;
    if (u.kind === 'task') {
      // Bounded idea shipped: task:idea:<k> becomes rocket:idea:<k> (one per segment, also when it hangs under a Now item).
      units.delete(id);
      const rid = `rocket:${id.slice(5)}`;
      put({ ...u, id: rid, kind: 'rocket', station: 'delivered', state: 'done', outcome: out, since: null, ...prSeqs(id) }, built);
      segOf.set(rid, Number(id.slice(10)));
    } else {
      put({ ...u, station: 'delivered', state: 'done', outcome: out, ...prSeqs(id) }, built);
    }
  }

  // Sub tasks ship with their segment: once a rocket of it is delivered they are assembled.
  for (const [sk, ids] of subSegs) {
    if (![...units.values()].some((x) => x.kind === 'rocket' && x.station === 'delivered' && segOf.get(x.id) === sk)) continue;
    for (const id of ids) { const t = units.get(id)!; t.station = 'assemble'; t.state = 'done'; }
  }

  // States of ideas/specs/plans without a ledger.
  const latestK = k;
  // An idea whose segment produced a spec/plan for a backlog item is consumed by it too.
  // So is an implicit idea (or the chat idea) whose segment only saw item work: that work is the item's (spec work-units §3, item đã rời file).
  const linkedSegs = new Set([...[...units.values()].filter((c) => c.parentId?.startsWith('bl:')).map((c) => `idea:${segOf.get(c.id)}`),
    ...[...ownedSegs].filter((s) => (s === 0 || implicit.has(s)) && !boundedEdit.has(s)).map((s) => `idea:${s}`)]);
  for (const x of units.values()) {
    const hasChild = [...units.values()].some((c) => c.parentId === x.id);
    if (x.kind === 'idea') {
      x.state = hasChild || linkedSegs.has(x.id) ? 'done' : x.id === `idea:${latestK}` && mainRunning ? 'active' : 'waiting';
    } else if (isTracked(x.id)) {
      continue;
    } else if (x.kind === 'spec') {
      // writing-plans running before its plan file exists: the newest spec is being planned, at the plan station.
      const newestSpec = [...units.values()].filter((p) => p.kind === 'spec').at(-1);
      const planning = !hasChild && lastLifecycle === 'plans' && mainRunning && newestSpec?.id === x.id;
      x.station = planning ? 'plan' : 'spec';
      x.state = hasChild ? 'done' : planning ? 'active' : 'waiting';
    } else if (x.kind === 'plan' && x.total === undefined) {
      const newestPlan = [...units.values()].filter((p) => p.kind === 'plan').at(-1);
      const writing = lastLifecycle === 'plans' && mainRunning && newestPlan?.id === x.id;
      x.station = writing ? 'plan' : 'planned';
      x.state = writing ? 'active' : 'waiting';
    } else if (x.kind === 'task' && x.id.startsWith('task:idea:')) {
      x.state = mainRunning && Number(x.id.slice(10)) === latestK ? 'active' : 'waiting';
    } else if (x.kind === 'rocket' && x.state !== 'done' && x.station === 'finish') {
      x.state = mainRunning && segOf.get(x.id) === latestK ? 'active' : 'waiting';
    }
  }
  // Report mode: the inferred children are dropped below, so nothing consumes an item.
  for (const xu of itemUnits) put(works.length ? xu[1] : consumed(xu), xu[0].seq);
  // Reported line: the main agent's reports draw its work; backlog items and Claude's todos stay as derived.
  if (works.length) {
    for (const id of [...units.keys()]) if (!id.startsWith('bl:') && !isTracked(id)) units.delete(id);
    for (const { unit, seq } of reportedUnits(works, i.files, mainRunning)) put(unit, seq);
    works.forEach((w, n) => {
      const r = units.get(`rocket:${w.key}`);
      const end = works[n + 1]?.firstSeq ?? Infinity;
      const prs = outcomes.filter((o) => o.o === 'pr' && o.seq > w.firstSeq && o.seq < end).map((o) => o.seq);
      if (r && prs.length) r.prSeqs = prs;
    });
    superpowers = true;
    warning = reportWarning(i.events, i.now) ?? warning;
  }

  // Confirmed rockets leave the line. A shipped, not-Done backlog item is confirmed as `bl:<id>@shipped` (line-tracker):
  // it leaves only while it is not Done, so ticking it later brings it back to be archived.
  for (const id of i.confirmed ?? []) {
    const ship = /^(bl:.+)@shipped$/.exec(id)?.[1];
    const x = units.get(ship ?? id);
    if (x?.kind === 'rocket' && (!ship || (x.outcome && x.outcome !== 'done'))) units.delete(x.id);
  }
  if (units.size === 0) put(idea0(i.events[0]?.at ?? null), 0);
  const idea0u = units.get('idea:0');
  if (idea0u && !units.has('idea:1') && !linkedSegs.has('idea:0') && ![...units.values()].some((c) => c.parentId === 'idea:0')) idea0u.state = mainRunning ? 'active' : 'waiting';

  const ordered = [...units.values()].sort((a, b) => (seqOf.get(a.id)! - seqOf.get(b.id)!));
  const anchor = [...ordered].reverse().find((x) => x.state === 'active') ?? [...ordered].reverse().find((x) => x.state !== 'done') ?? ordered.at(-1)!;
  const anchorStation: LineStation = anchor.kind === 'spec' && anchor.station === 'spec' ? 'brainstorm' : anchor.station;

  /** A consumed item's work sits at its newest live child (spec/plan/task/rocket). */
  const childStation = (id: string): LineStation => {
    const kids = ordered.filter((x) => x.rootId === id && x.id !== id).reverse();
    return (kids.find((x) => x.state === 'active') ?? kids.find((x) => x.state !== 'done') ?? kids[0])?.station ?? anchorStation;
  };
  // Workers (luật 9): running subagents not bound to a task.
  const taskBound = (d: string) => /\bTask\s+\d+\b/i.test(d) && ordered.some((x) => x.kind === 'task' && x.state === 'active');
  const finalBound = (d: string) => /\bfinal\b/i.test(d) && ordered.some((x) => x.kind === 'rocket' && x.station === 'final');
  const workers: LineWorker[] = Object.values(agents)
    .filter((a) => a.sessionId === i.sessionId && a.ref !== 'main' && a.status === 'running' && !taskBound(a.description) && !finalBound(a.description))
    .map((a) => {
      const unit = units.get(boundTo.get(a.ref) ?? (dispatched.has(a.ref) ? `task:${a.ref}` : ''));
      return unit ? { ref: a.ref, role: roleOf(a), description: a.description, station: unit.state === 'done' ? childStation(unit.id) : unit.station, unitId: unit.id }
        : { ref: a.ref, role: roleOf(a), description: a.description, station: anchorStation };
    });
  // Awaiting (👋): nothing runs (main idle/suspended, no subagent running), no ❓ pending, the session didn't error, and
  // main's last message since your last reply asks you something. Any session, any stage: it waits at the newest open
  // unit of its own work (not backlog items, not Claude's todos), else at the coordinator's station (no unit).
  const awaiting = ((): LineAwaiting | null => {
    if (mainRunning || pending.size || !said || said.seq < userSeq || said.t !== 'message.assistant') return null;
    if (agents[agentKey(i.sessionId, 'main')]?.status === 'error') return null;
    if (Object.values(agents).some((a) => a.sessionId === i.sessionId && a.ref !== 'main' && a.status === 'running')) return null;
    const text = askOf(said.text);
    if (!text) return null;
    const open = [...ordered].reverse().find((x) => x.state !== 'done' && !x.id.startsWith('bl:') && !isTracked(x.id));
    return open ? { station: open.station, unitId: open.id, since: said.at, text } : { station: anchorStation, since: said.at, text };
  })();
  // The coordinator is always on the line (drawn on top of it); `active` says whether it is running. It also steers
  // while its background subagents run, and while it picks up one's hand-back (main's turn resumes on that notification,
  // up to ~30 s later): an idle, live session with a subagent finished after main's last turn.
  const lastAt = (t: AppEvent['t']) => { for (let k = i.events.length - 1; k >= 0; k--) if (i.events[k].t === t) return k; return -1; };
  const lastSession = [...i.events].reverse().find((e) => e.t === 'session.updated' || e.t === 'session.created');
  const live = !!lastSession && 'session' in lastSession && lastSession.session.state === 'idle';
  const subRunning = Object.values(agents).some((a) => a.sessionId === i.sessionId && a.ref !== 'main' && a.status === 'running');
  const handingBack = live && !subRunning && lastAt('agent.finished') > lastAt('turn.finished');
  const steering = !mainRunning && live && (subRunning || handingBack);
  workers.unshift({ ref: 'main', role: 'Orchestration', station: anchorStation, active: mainRunning || steering,
    description: mainRunning ? t('line.working') : subRunning && live ? t('line.waitSubagent') : handingBack ? t('line.receiving') : awaiting ? t('line.waitApproval') : t('line.idle') });

  const recent = buildingRecent ?? ordered
    .filter((x) => EMOJI[x.kind] && x.id !== 'idea:0')
    .map((x) => `${EMOJI[x.kind]} ${x.title}${x.outcome ? ` · ${x.outcome}` : ''}`)
    .slice(-3);

  return {
    sessionId: i.sessionId, mode: superpowers ? 'superpowers' : 'chat', units: ordered, workers,
    asks: pending.size ? [{ station: anchorStation, count: pending.size }] : [],
    recent, warning, ...(awaiting ? { awaiting } : {}), updatedAt: i.now,
  };
}

/** Units of plans whose ledger is no longer visible (deleted before a restart) carried over from the stored line. */
export function carryOver(next: SessionLineDTO, prev: SessionLineDTO | null, confirmed: string[] = []): SessionLineDTO {
  if (!prev) return next;
  const has = new Set([...next.units.map((u) => u.id), ...confirmed]);
  const built = new Set(next.units.filter((u) => u.kind === 'task' || u.kind === 'rocket').map((u) => u.parentId));
  const extra = prev.units.filter((u) => (u.kind === 'task' || u.kind === 'rocket') && u.parentId?.startsWith('plan:')
    && has.has(u.parentId) && !built.has(u.parentId) && !has.has(u.id));
  if (!extra.length) return next;
  const units = next.units.map((u) => {
    const planDone = extra.some((x) => x.parentId === u.id);
    return planDone ? { ...u, state: 'done' as const, total: prev.units.find((p) => p.id === u.id)?.total, doneCount: prev.units.find((p) => p.id === u.id)?.doneCount } : u;
  });
  const settled = extra.map((u) => u.kind === 'task' && u.state !== 'done' ? { ...u, station: 'assemble' as const, state: 'done' as const, since: null } : u);
  return { ...next, units: [...units, ...settled] };
}
