import { t } from '@af/shared';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { AppError } from '../util/errors.ts';
import { parseBacklog } from './line-sources.ts';

/** A confirm that can't apply: the unit isn't a delivered rocket of this line (HTTP 409). */
export class ConfirmError extends AppError {
  constructor(message: string) { super(409, message); }
}

const OWN_BACKLOG = /\/\.backlogs\/[^/]+\.md$/;
const CONTINUATION = /^[ \t]+\S/;

/**
 * Why the daemon may not write `path` for a session in `cwd`, or null when it may: it must be an absolute
 * `.backlogs/<slug>.md` under cwd, and (symlinks) its folder, the file itself and `extraDirs` must really live inside cwd.
 */
export function backlogWriteRefusal(path: string, cwd: string, extraDirs: string[] = []): string | null {
  const root = resolve(cwd);
  if (resolve(path) !== path || !path.startsWith(root + sep) || !OWN_BACKLOG.test(path)) return 'Not a backlog file of this session';
  const realRoot = real(root);
  for (const d of [dirname(path), ...(existsSync(path) ? [path] : []), ...extraDirs.filter((x) => existsSync(x))]) {
    const r = real(d);
    if (!realRoot || !r || !r.startsWith(realRoot + sep)) return 'Backlog folder resolves outside the session folder';
  }
  return null;
}

/**
 * Moves one `✅ Done` item of a hand-edited `.backlogs/<slug>.md` into `.backlogs/archive/<slug>.md`.
 * The item is the Done line carrying `marker` (`<!-- af:… -->`) when given and present, else the one with parseBacklog
 * `key`; a trailing `#done` (unit id of a key that collides across sections) is accepted.
 * Only the item's own lines (the `- …` line plus following indented lines) leave the source; when it was found by
 * `marker`, the other items carrying that marker (stale copies, e.g. left in Inbox) leave the source too and are
 * archived under the Done item as `  - (old copy) <text>` (their indented lines one level deeper).
 * Every other byte stays.
 * The archive is written before the source is touched. Returns the archive path.
 */
export function archiveBacklogItem(path: string, key: string, cwd: string, marker?: string): string {
  const archiveDir = join(dirname(path), 'archive');
  const refused = backlogWriteRefusal(path, cwd, [archiveDir]);
  if (refused) throw new ConfirmError(refused);
  let md: string;
  try { md = readFileSync(path, 'utf8'); } catch { throw new ConfirmError('Backlog file not found'); }
  const items = parseBacklog(md);
  const done = items.filter((it) => it.section === 'done' || it.checked);   // a ticked item is finished wherever it sits
  const byMarker = marker ? done.find((it) => it.marker === marker) : undefined;
  const item = byMarker ?? done.find((it) => it.key === key)
    ?? (key.endsWith('#done') ? done.find((it) => it.key === key.slice(0, -5)) : undefined);
  if (!item) throw new ConfirmError('Item is no longer in the backlog’s Done section');

  const rows = md.split('\n');
  // An item runs over indented lines, and over blank lines only when an indented line follows them.
  const endOf = (line: number): number => {
    let end = line + 1;
    for (let j = end; j < rows.length; j++) {
      if (CONTINUATION.test(rows[j]!)) end = j + 1;
      else if (rows[j]!.trim() !== '') break;
    }
    return end;
  };
  const copies = byMarker ? items.filter((it) => it.marker === marker && it.line !== item.line) : [];
  const taken = [...rows.slice(item.line, endOf(item.line)), ...copies.flatMap((c) => {
    const [first, ...more] = rows.slice(c.line, endOf(c.line));
    const text = first!.replace(/^\s*[-*+]\s+(?:\[[ xX]\]\s+)?/, '').replace(/\s*<!--\s*af:[a-z0-9]+\s*-->\s*$/, '');
    return [`  - ${t('line.oldCopy')} ${text}`, ...more.map((m) => (m.trim() ? `  ${m}` : m))];
  })];
  const gone = [item, ...copies].map((it) => it.line).sort((a, b) => b - a);

  const slug = basename(path, '.md');
  const archive = join(archiveDir, `${slug}.md`);
  mkdirSync(dirname(archive), { recursive: true });
  writeFileSync(archive, withItem(existsSync(archive) ? readFileSync(archive, 'utf8') : null, slug, taken));

  for (const line of gone) rows.splice(line, endOf(line) - line);   // bottom-up: earlier line numbers stay valid
  writeFileSync(path, rows.join('\n'));
  return archive;
}

/** Archive text with `lines` appended at the end of its `## … Done` section (created when missing). */
function withItem(md: string | null, slug: string, lines: string[]): string {
  if (md === null) return `# Archive: ${slug}\n\n## ✅ Done\n${lines.join('\n')}\n`;
  const rows = md.split('\n');
  const head = rows.findIndex((r) => /^##(?!#)\s+.*\bdone\b/i.test(r));
  if (head < 0) return `${md.replace(/\n*$/, '')}\n\n## ✅ Done\n${lines.join('\n')}\n`;
  let at = rows.findIndex((r, i) => i > head && /^##(?!#)\s/.test(r));
  if (at < 0) at = rows.length;
  while (at > head + 1 && rows[at - 1] === '') at--;   // after the section's last line, before its trailing blank lines
  rows.splice(at, 0, ...lines);
  return rows.join('\n');
}

const real = (p: string): string | null => { try { return realpathSync(p); } catch { return null; } };
