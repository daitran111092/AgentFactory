import { isAbsolute, resolve } from 'node:path';

const HEREDOC_BODY = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g;
const QUOTED = /"(?:[^"\\]|\\.)*"|'[^']*'/g;
const SCRATCH = /^(?:\/tmp\/|\/private\/tmp\/|\/dev\/)/;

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

/** Target of a leading `cd <dir>` (`"…"` / `'…'` quoted paths may hold spaces), unresolved; null when there is none. */
function leadingCd(cmd: string): string | null {
  const m = /^\s*cd\s+(?:"([^"]*)"|'([^']*)'|([^'"\s;&|<>]+))\s*(?:\d*>{1,2}\s*&?[^\s;&|<>]+\s*)*(?:&&|;|\n|$)/.exec(cmd);
  return m ? (m[1] ?? m[2] ?? m[3]) : null;
}

/** Each top-level sub-command (heredoc bodies cut) and the shell cwd in effect when it runs (null after a cd to an unknown target). */
function shellSteps(cmd: string, cur: string): { seg: string; cwd: string | null }[] {
  let at: string | null = cur;
  const steps: { seg: string; cwd: string | null }[] = [];
  for (const seg of topSegments(cmd.replace(HEREDOC_BODY, (m) => m.split('\n')[0]))) {
    steps.push({ seg, cwd: at });
    const d = leadingCd(seg);
    if (d === null) continue;
    at = at === null || d === '-' || d.startsWith('~') || d.includes('$') ? null : resolve(at, d);
  }
  return steps;
}

/**
 * Files a shell command writes: redirect / tee targets resolved against the cwd of their own sub-command. Heredoc bodies
 * and quoted text are data, not commands; scratch paths (/tmp, /dev) never count.
 */
export function bashWrites(cmd: string, cwd: string): string[] {
  const vars = new Map<string, string>();
  const paths: string[] = [];
  for (const { seg, cwd: at } of shellSteps(cmd, cwd)) {
    const bare = seg.replace(QUOTED, '""').replace(/\$\{?(\w+)\}?/g, (m, v: string) => vars.get(v) ?? m);
    const targets = [
      ...[...bare.matchAll(/(?:^|[^\d&>=<\-])>{1,2}\s*([^\s;&|<>()]+)/g)].map((m) => m[1]),
      ...[...bare.matchAll(/\btee\s+(?:-a\s+)?([^\s;&|<>()]+)/g)].map((m) => m[1]),
    ];
    for (const t of targets) {
      if (t.startsWith('&') || t === '""' || t.includes('$') || t.startsWith('~')) continue;
      const p = isAbsolute(t) ? resolve(t) : at ? resolve(at, t) : null;
      if (p && !SCRATCH.test(p)) paths.push(p);
    }
    // A plain `V=value` (quoted or not) is seen by the sub-commands after it.
    const as = /^(?:export\s+)?(\w+)=(?:"([^"$`]*)"|'([^']*)'|([^\s"'$`;&|()]+))$/.exec(seg);
    if (as) vars.set(as[1], as[2] ?? as[3] ?? as[4]);
  }
  return [...new Set(paths)];
}
