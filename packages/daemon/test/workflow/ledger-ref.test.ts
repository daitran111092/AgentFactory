import { describe, it, expect } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpDir } from '../helpers.ts';
import type { AppEvent, AppEventBody } from '@af/shared';
import { ledgerRefOf, ledgerRefOfEvent } from '../../src/workflow/ledger-ref.ts';

let seq = 0;
const ev = (b: AppEventBody): AppEvent => ({ ...b, seq: ++seq, at: '2026-09-30T10:00:00Z' } as AppEvent);
const bash = (command: string) => ev({ t: 'tool.called', sessionId: 's1', agentRef: 'main', toolUseId: `b${seq}`, name: 'Bash', input: { command } });
const touched = (...paths: string[]) => ev({ t: 'files.touched', sessionId: 's1', agentRef: 'main', paths });
const CWD = '/repo';

describe('ledgerRefOfEvent', () => {
  it('files.touched inside .superpowers/sdd/<name>/', () => {
    expect(ledgerRefOfEvent(touched('/repo/src/a.ts', '/repo/.superpowers/sdd/2026-09-30-demo/progress.md'), CWD)).toBe('/repo/.superpowers/sdd/2026-09-30-demo');
  });

  it('Bash command writing into the ledger dir (relative or absolute)', () => {
    expect(ledgerRefOfEvent(bash('echo "Task 1: complete" >> /repo/.superpowers/sdd/demo/progress.md'), CWD)).toBe('/repo/.superpowers/sdd/demo');
    expect(ledgerRefOfEvent(bash('cat > .superpowers/sdd/demo/progress.md <<EOF\nx\nEOF'), CWD)).toBe('/repo/.superpowers/sdd/demo');
    expect(ledgerRefOfEvent(bash('mkdir -p .superpowers/sdd/demo && echo x'), CWD)).toBe('/repo/.superpowers/sdd/demo');
    expect(ledgerRefOfEvent(bash('printf "a" | tee -a .superpowers/sdd/demo/progress.md'), CWD)).toBe('/repo/.superpowers/sdd/demo');
    expect(ledgerRefOfEvent(bash('cp /tmp/brief.md .superpowers/sdd/demo/task-1-brief.md'), CWD)).toBe('/repo/.superpowers/sdd/demo');
  });

  it('Bash only reading a ledger does not adopt it (another session looking at someone else\'s run)', () => {
    expect(ledgerRefOfEvent(bash('cat .superpowers/sdd/demo/progress.md'), CWD)).toBeNull();
    expect(ledgerRefOfEvent(bash("sed -n '/## Progress/,$p' /repo/.superpowers/sdd/demo/progress.md | head"), CWD)).toBeNull();
    expect(ledgerRefOfEvent(bash('find . -path "*/.superpowers/sdd/*" -name "*.md"; ls /repo/.superpowers/sdd/demo'), CWD)).toBeNull();
    expect(ledgerRefOfEvent(bash('cp .superpowers/sdd/demo/progress.md /tmp/x.md'), CWD)).toBeNull();
    expect(ledgerRefOfEvent(bash("cat > /tmp/probe.ts <<'EOF'\nconst dir = '/repo/.superpowers/sdd/demo';\nEOF"), CWD)).toBeNull();
  });

  it('Bash call to an SDD script with a plan file', () => {
    expect(ledgerRefOfEvent(bash('bash scripts/sdd-workspace docs/plans/2026-09-30-demo.md'), CWD)).toBe('/repo/.superpowers/sdd/2026-09-30-demo');
    expect(ledgerRefOfEvent(bash('~/.claude/x/scripts/task-start "docs/plans/demo.md" 3'), CWD)).toBe('/repo/.superpowers/sdd/demo');
    expect(ledgerRefOfEvent(bash('scripts/task-done docs/plans/demo.md 3 abc -- pnpm test'), CWD)).toBe('/repo/.superpowers/sdd/demo');
  });

  it('ignores paths outside cwd and unsafe names', () => {
    expect(ledgerRefOfEvent(touched('/other/.superpowers/sdd/demo/progress.md'), CWD)).toBeNull();
    expect(ledgerRefOfEvent(bash('cat ../../x/.superpowers/sdd/demo/progress.md'), CWD)).toBeNull();
    expect(ledgerRefOfEvent(bash('ls .superpowers/sdd/../progress.md'), CWD)).toBeNull();
    expect(ledgerRefOfEvent(bash('ls .superpowers/sdd/'), CWD)).toBeNull();
    expect(ledgerRefOfEvent(ev({ t: 'tool.called', sessionId: 's1', agentRef: 'main', toolUseId: 'r', name: 'Read', input: { file_path: '/repo/.superpowers/sdd/demo/progress.md' } }), CWD)).toBeNull();
  });

  it('a linked worktree of the cwd repo (sibling dir, after cd, through shell vars); not an unrelated repo', () => {
    // WEB-328: session cwd is the repo, the SDD run lives in `git worktree add ../repo-web328`.
    const base = tmpDir('af-ref-'), repo = join(base, 'repo'), wt = join(base, 'repo-wt'), other = join(base, 'other');
    mkdirSync(join(repo, '.git', 'worktrees', 'wt'), { recursive: true });
    for (const [dir, gitdir] of [[wt, join(repo, '.git', 'worktrees', 'wt')], [other, '/elsewhere/.git/worktrees/x']]) {
      mkdirSync(join(dir, '.superpowers', 'sdd', 'plan-a'), { recursive: true });
      writeFileSync(join(dir, '.git'), `gitdir: ${gitdir}\n`);
    }
    const L = join(wt, '.superpowers', 'sdd', 'plan-a');
    const S = '/home/u/.claude/plugins/x/scripts';
    expect(ledgerRefOfEvent(bash(`cd ${wt} && S=${S}; P=aidlc-docs/construction/U/plans/plan-a.md; bash $S/sdd-workspace $P`), repo)).toBe(L);
    expect(ledgerRefOfEvent(bash(`W=${L}; mkdir -p $W; cat > $W/progress.md <<'EOF'\n# SDD ledger\nEOF`), repo)).toBe(L);
    expect(ledgerRefOfEvent(bash(`cd ${wt} && W=.superpowers/sdd/plan-a; cat >> $W/progress.md <<'EOF'\nTask 1: complete\nEOF`), repo)).toBe(L);
    expect(ledgerRefOfEvent(bash(`cd ${other} && bash ${S}/task-start plans/plan-a.md 1`), repo)).toBeNull();
    expect(ledgerRefOfEvent(bash(`echo x >> ${other}/.superpowers/sdd/plan-a/progress.md`), repo)).toBeNull();
    rmSync(base, { recursive: true, force: true });
  });

  it('unrelated events → null', () => {
    expect(ledgerRefOfEvent(bash('pnpm test'), CWD)).toBeNull();
    expect(ledgerRefOfEvent(ev({ t: 'message.user', sessionId: 's1', text: '.superpowers/sdd/demo', imageCount: 0 }), CWD)).toBeNull();
  });
});

describe('ledgerRefOf', () => {
  it('latest touch wins', () => {
    const events = [bash('scripts/sdd-workspace docs/plans/a.md'), touched('/repo/src/x.ts'), bash('echo x >> .superpowers/sdd/b/progress.md'), bash('cat .superpowers/sdd/a/progress.md')];
    expect(ledgerRefOf(events, CWD)).toBe('/repo/.superpowers/sdd/b');
    expect(ledgerRefOf([], CWD)).toBeNull();
  });
});
