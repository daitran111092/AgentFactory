// Temp project for the Session Line e2e: spec + plan files the scenario "writes", and an SDD ledger the spec rewrites.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function makeLineProject(): string {
  // realpath: fake-claude's process.cwd() (used for {{cwd}}) is the resolved path; macOS tmpdir is a /var → /private/var symlink.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'af-e2e-line-')));
  mkdirSync(join(root, 'docs', 'specs'), { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'specs', 'line-demo.md'), '# Line demo spec\n');
  writeFileSync(join(root, 'docs', 'plans', 'line-demo.md'),
    '# Line demo plan\n\n**Spec:** `docs/specs/line-demo.md`\n\n### Task 1: First\n\n### Task 2: Second\n');
  writeLineLedger(root, '');
  return root;
}

export function writeLineLedger(root: string, body: string): void {
  const dir = join(root, '.superpowers', 'sdd', 'line-demo');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'progress.md'), `# SDD ledger — plan: docs/plans/line-demo.md\n\n${body}`);
}
