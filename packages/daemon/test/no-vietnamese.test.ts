import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

// Guard: no user-visible Vietnamese in source. All visible text goes through the
// catalog (packages/shared/src/i18n/en.ts). Comments and test files are exempt.

const ROOT = join(import.meta.dirname, '..', '..', '..');
const DIRS = ['ui', 'relay-ui', 'shared', 'daemon'].map((p) => join(ROOT, 'packages', p, 'src'));
const SKIP_FILES = new Set(['fileIcons.data.ts']);
// Latin-1 letters + Latin Extended + Vietnamese block; × and ÷ are symbols, not letters.
const VI = /[À-ɏḀ-ỿ]/;
const NOT_LETTER = /[×÷]/g;

/** Lines that legitimately contain Vietnamese: parsers/matchers of external text. */
const ALLOW: { file: string; includes: string; reason: string }[] = [
  { file: 'packages/daemon/src/adapters/v1/dossier.ts', includes: 'không cần', reason: 'parses Vietnamese dossier documents' },
  { file: 'packages/daemon/src/adapters/v1/dossier.ts', includes: 'bị ảnh hưởng', reason: 'parses Vietnamese dossier documents' },
  { file: 'packages/daemon/src/workflow/derive-line.ts', includes: 'const CUE =', reason: 'matches Vietnamese assistant text' },
  { file: 'packages/daemon/src/workflow/derive-line.ts', includes: 'const YOUR_CUE =', reason: 'matches Vietnamese assistant text' },
  { file: 'packages/daemon/src/workflow/derive-line.ts', includes: 'const YOU =', reason: 'matches Vietnamese assistant text' },
  { file: 'packages/daemon/src/workflow/work-units.ts', includes: 'const STOP =', reason: 'stop words of Vietnamese task titles' },
  { file: 'packages/daemon/src/sessions/manager.ts', includes: 'LEGACY_INTERRUPTED =', reason: 'legacy match: old stored message' },
  { file: 'packages/daemon/src/accounts/service.ts', includes: 'LEGACY_PLACEHOLDER_LABELS =', reason: 'legacy match: old stored labels' },
];

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name) && !/\.test\./.test(name) && !SKIP_FILES.has(name)) out.push(p);
  }
}

/** Code part of a line with any trailing `//` comment removed (strings with `//` such as URLs are kept). */
function codePart(line: string): string {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === '/' && line[i + 1] === '/') return line.slice(0, i);
  }
  return line;
}

export function findVietnamese(): string[] {
  const files: string[] = [];
  for (const d of DIRS) walk(d, files);
  const hits: string[] = [];
  for (const f of files) {
    const rel = relative(ROOT, f).split(sep).join('/');
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      const trimmed = line.trim();
      if (/^(\/\/|\*|\/\*)/.test(trimmed)) return;
      const code = codePart(line).replace(NOT_LETTER, '');
      if (!VI.test(code)) return;
      if (ALLOW.some((a) => rel === a.file && line.includes(a.includes))) return;
      hits.push(`${rel}:${i + 1}: ${trimmed}`);
    });
  }
  return hits;
}

describe('no untranslated Vietnamese in source', () => {
  it('has no Vietnamese text outside comments, tests and the allowlist', () => {
    expect(findVietnamese(), 'move visible text to packages/shared/src/i18n/en.ts and use t()').toEqual([]);
  });
});
