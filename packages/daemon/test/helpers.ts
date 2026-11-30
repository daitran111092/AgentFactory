import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const FAKE_CLAUDE = resolve(here, '..', '..', 'fake-claude', 'bin', 'fake-claude.mjs');
export const FAKE_CODEX = resolve(here, '..', '..', 'fake-claude', 'bin', 'fake-codex.mjs');
export const FAKE_OPENCODE = resolve(here, '..', '..', 'fake-claude', 'bin', 'fake-opencode.mjs');
export const tmpDir = (prefix = 'af-') => mkdtempSync(join(tmpdir(), prefix));
export function writeScenario(obj: unknown): string {
  const f = join(tmpDir('af-scn-'), 'scenario.json');
  writeFileSync(f, JSON.stringify(obj));
  return f;
}
