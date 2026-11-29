import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { AppEvent } from '@af/shared';
import { shellSteps } from './line-sources.ts';

const SEG = '.superpowers/sdd/';
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SCRIPT = /\b(?:sdd-workspace|task-start|task-done|task-brief|review-package)\s+['"]?([^\s'"]+\.md)\b/g;
/** Tokens of a shell command that contain the SDD segment. */
const SDD_TOKEN = /[^\s'"=()<>|;&]*\.superpowers\/sdd\/[^\s'"()<>|;&]*/g;
/** Right before a token: it is a redirect / tee / mkdir / touch target. */
const WRITE_BEFORE = /(?:>>?|\btee(?:\s+-a)?|\bmkdir(?:\s+-p)?|\btouch)\s*['"]?$/;
/** A token ending a cp / mv / ln / install command: its destination. */
const COPY_CMD = /^\s*(?:cp|mv|ln|install)\b/;

/**
 * Whether the token at `at..end` of `cmd` is written to. Only a write adopts a ledger: reading another session's
 * ledger (cat, sed, find, a probe script quoting the path) must not make it this session's run.
 */
function writes(cmd: string, at: number, end: number): boolean {
  if (WRITE_BEFORE.test(cmd.slice(cmd.lastIndexOf('\n', at - 1) + 1, at))) return true;
  const start = Math.max(...[';', '&', '|', '\n'].map((ch) => cmd.lastIndexOf(ch, at - 1))) + 1;
  const stop = cmd.slice(end).search(/[;&|\n]/);
  const rest = stop < 0 ? cmd.slice(end) : cmd.slice(end, end + stop);
  return COPY_CMD.test(cmd.slice(start, at)) && /^['"]?\s*$/.test(rest);
}

/** `<root>/.superpowers/sdd/<name>` for a path containing the segment (relative to `at`), only if it stays in cwd's repo. */
function dirFromPath(p: string, cwd: string, at = cwd): string | null {
  const i = p.indexOf(SEG);
  if (i < 0) return null;
  const name = p.slice(i + SEG.length).split('/')[0];
  if (!name || !NAME.test(name) || name.includes('..')) return null;
  const prefix = p.slice(0, i);
  if (prefix.split('/').includes('..')) return null;
  return inside(resolve(at, prefix + SEG + name), cwd);
}

/** `dir` when it is inside cwd or inside a linked worktree of cwd's repo (`git worktree add ../repo-x`). */
function inside(dir: string, cwd: string): string | null {
  return inRepo(dir, cwd) ? dir : null;
}

/** Inside cwd, or in a linked worktree whose `.git` file points under `<cwd>/.git/`. */
export function inRepo(p: string, cwd: string): boolean {
  const root = resolve(cwd);
  return p.startsWith(root + sep) || linkedGitDir(p)?.startsWith(join(root, '.git') + sep) === true;
}

/** The `gitdir:` of the linked worktree holding `p` (its nearest `.git` is a file), else null. */
export function linkedGitDir(p: string): string | null {
  for (let d = p; d !== dirname(d); d = dirname(d)) {
    const g = join(d, '.git');
    if (!existsSync(g)) continue;
    if (!statSync(g).isFile()) return null;
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(g, 'utf8'));
    return m ? resolve(d, m[1]) : null;
  }
  return null;
}

/** `$V` / `${V}` replaced by a preceding plain `V=value` of the command (`W=<ledger>; cat > $W/progress.md`). */
const withVars = (seg: string, vars: Map<string, string>): string => seg.replace(/\$\{?(\w+)\}?/g, (m, v: string) => vars.get(v) ?? m);

/** Ledger dir one event writes into or runs a script on (spec §4.1), or null. Tool input is untrusted: nothing outside cwd. */
export function ledgerRefOfEvent(e: AppEvent, cwd: string): string | null {
  if (e.t === 'files.touched') {
    let found: string | null = null;
    for (const p of e.paths) found = dirFromPath(p, cwd) ?? found;
    return found;
  }
  if (e.t !== 'tool.called' || e.name !== 'Bash' || typeof e.input.command !== 'string') return null;
  let found: string | null = null;
  const vars = new Map<string, string>();
  // Per sub-command: its shell dir (after a leading `cd`) and the plain vars set before it; heredoc bodies stay data.
  for (const { seg, cwd: at } of shellSteps(e.input.command, cwd).steps) {
    const cmd = withVars(seg, vars);
    const dir = at ?? cwd;
    for (const m of cmd.matchAll(SDD_TOKEN)) if (writes(cmd, m.index, m.index + m[0].length)) found = dirFromPath(m[0], cwd, dir) ?? found;
    for (const m of cmd.matchAll(SCRIPT)) {
      const name = basename(m[1], '.md');
      if (NAME.test(name)) found = inside(resolve(dir, SEG + name), cwd) ?? found;
    }
    const as = /^(?:export\s+)?(\w+)=(?:"([^"$`]*)"|'([^']*)'|([^\s"'$`;&|()]+))$/.exec(cmd);
    if (as) vars.set(as[1], as[2] ?? as[3] ?? as[4]);
  }
  return found;
}

export function ledgerRefOf(events: AppEvent[], cwd: string): string | null {
  let found: string | null = null;
  for (const e of events) found = ledgerRefOfEvent(e, cwd) ?? found;
  return found;
}
