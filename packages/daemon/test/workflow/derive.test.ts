import { describe, it, expect } from 'vitest';
import type { AppEvent, AppEventBody, SessionDTO } from '@af/shared';
import { deriveWorkflow, type DeriveInput } from '../../src/workflow/derive.ts';

const PLAN = [
  '# Demo Implementation Plan', '',
  '### Task 1: Shared types', 'body', '',
  '### Task 2: Repo layer', '',
  '### Task 3: HTTP routes', '',
  '### Task 4 — UI wiring', '',
].join('\n');
const HEAD = '# SDD ledger — plan: docs/plans/demo.md\n\n## Pre-flight scan\n| a | b |\n';

let seq = 0;
const ev = (b: AppEventBody, at = '2026-09-30T10:00:00Z'): AppEvent => ({ ...b, seq: ++seq, at } as AppEvent);
const sess = (state: SessionDTO['state']): SessionDTO => ({
  id: 's1', projectId: 'p', sliceId: null, cwd: '/r', claudeSessionId: null, runner: 'cli', state, title: 't',
  tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false,
  createdAt: '2026-09-30T09:00:00Z', updatedAt: '2026-09-30T09:00:00Z',
});
const spawn = (id: string, description: string, at?: string) =>
  ev({ t: 'agent.spawned', sessionId: 's1', agentRef: `sub:${id}`, parentRef: 'main', kind: 'general-purpose', description }, at);
const bash = (id: string, command: string, at?: string) =>
  ev({ t: 'tool.called', sessionId: 's1', agentRef: 'main', toolUseId: id, name: 'Bash', input: { command } }, at);
const input = (over: Partial<DeriveInput> = {}): DeriveInput => ({
  sessionId: 's1', ledgerDir: '/r/.superpowers/sdd/demo', planPath: 'docs/plans/demo.md', planMd: PLAN, ledgerMd: HEAD,
  events: [ev({ t: 'session.created', session: sess('running') })], now: '2026-09-30T10:05:00Z', ...over,
});
const st = (w: ReturnType<typeof deriveWorkflow>) => w.tasks.map((t) => `${t.n}:${t.station}${t.active ? '*' : ''}`).join(' ');

describe('ledger task lines', () => {
  it('a deferred-minor note after complete keeps the task done, whatever it mentions ("final review")', () => {
    const w = deriveWorkflow(input({ ledgerMd: HEAD + 'Task 1: complete (commits a..b, review clean)\nTask 1: minor (deferred → Task 14 runbook + final review): (1) x\n' }));
    expect(w.tasks[0].station).toBe('done');
  });
  it('done is sticky against later review/implement notes; only a fix reopens it', () => {
    expect(deriveWorkflow(input({ ledgerMd: HEAD + 'Task 2: complete\nTask 2: review notes for the final pass\n' })).tasks[1].station).toBe('done');
    expect(deriveWorkflow(input({ ledgerMd: HEAD + 'Task 2: complete\nTask 2: fix round 2 dispatched\n' })).tasks[1].station).toBe('fix');
  });
});

describe('plan task headings', () => {
  it('reads tasks under ## or #### headings too (writing-plans output varies), not a # title', () => {
    const md = ['# Plan', '', '## Global Constraints', '', '## Task 1: Shared protocol', 'x', '', '## Task 2: Relay scaffold', '', '#### Task 3: Deep heading', '', '# Task 9: not a task'].join('\n');
    expect(deriveWorkflow(input({ planMd: md })).tasks.map((t) => `${t.n}:${t.title}`)).toEqual(['1:Shared protocol', '2:Relay scaffold', '3:Deep heading']);
  });
});

describe('deriveWorkflow', () => {
  it('lists plan tasks (":" and "—" headings) as queued; title from H1', () => {
    const w = deriveWorkflow(input());
    expect(st(w)).toBe('1:queued 2:queued 3:queued 4:queued');
    expect(w.tasks[3].title).toBe('UI wiring');
    expect(w.title).toBe('Demo Implementation Plan');
    expect(w.mode).toBe('inline');
    expect(w.final).toBe('none');
    expect(w.warning).toBeNull();
  });

  it('implementer DONE_WITH_CONCERNS counts as review', () => {
    const w = deriveWorkflow(input({ ledgerMd: HEAD + 'Task 2: implementer DONE_WITH_CONCERNS b1 — minor doubt\n' }));
    expect(w.tasks.find((t) => t.n === 2)!.station).toBe('review');
  });

  it('classifies each task by its last meaningful ledger line (subagent ledger)', () => {
    const ledger = HEAD + [
      'Task 1: dispatched implementer (haiku), base 2c068a5',
      'Task 1: implementer DONE 94afa35',
      'Task 1: review Needs fixes — Critical: x; fix round 1 dispatched (resume implementer)',
      'Task 1: fix round 1/5 (1 addressed, 0 open; commits 94afa35..2ab3a54)',
      'Task 1: minor (deferred): config cast',
      'Task 1: complete (commits 2c068a5..2ab3a54, review clean after 1 fix round)',
      'Task 2: dispatched implementer (sonnet), base 2ab3a54',
      'Task 2: implementer DONE 103526c',
      'Task 3: dispatched implementer (haiku), base 103526c',
      'Task 3: implementer DONE 6c7ce13',
      'Task 3: review Needs fixes — Important: y; fix round 1 dispatched',
    ].join('\n');
    const w = deriveWorkflow(input({ ledgerMd: ledger }));
    expect(st(w)).toBe('1:done 2:review 3:fix 4:queued');
    expect(w.tasks[0]).toMatchObject({ fixRounds: 1, deferredMinors: 1 });
    expect(w.tasks[0].lines[0]).toBe('dispatched implementer (haiku), base 2c068a5');
    expect(w.tasks[2].fixRounds).toBe(1);
    expect(w.mode).toBe('subagent');
    expect(w.recent).toEqual([
      'Task 3: dispatched implementer (haiku), base 103526c',
      'Task 3: implementer DONE 6c7ce13',
      'Task 3: review Needs fixes — Important: y; fix round 1 dispatched',
    ]);
  });

  it('a finished fix round without a new dispatch waits for re-review', () => {
    const ledger = HEAD + 'Task 2: implementer DONE a\nTask 2: fix round 2/5 (1 addressed, 0 open)\n';
    const w = deriveWorkflow(input({ ledgerMd: ledger }));
    expect(w.tasks[1]).toMatchObject({ station: 'review', fixRounds: 2 });
  });

  it('tolerates markdown decorations and unknown lines', () => {
    const ledger = HEAD + [
      '- **Task 1:** complete (commits a..b)',
      '* Task 2: ⚠️ resolved — wired in Task 11',
      'Task 2: dispatched implementer',
      'Task 2: Ruling R3: keep notices',
      'Random note that is not a task line',
      'Task 9: complete (commits c..d)',
      'Task x: nonsense',
    ].join('\n');
    const w = deriveWorkflow(input({ ledgerMd: ledger }));
    expect(st(w)).toBe('1:done 2:implement 3:queued 4:queued 9:done');
    expect(w.tasks.find((t) => t.n === 9)!.title).toBe('Task 9');
  });

  it('final lines: review → fix → done once the ledger dir is gone', () => {
    const done = HEAD + 'Task 1: complete\nTask 2: complete\nTask 3: complete\nTask 4: complete\n';
    expect(deriveWorkflow(input({ ledgerMd: done + 'Final review dispatched (opus)\n' })).final).toBe('review');
    expect(deriveWorkflow(input({ ledgerMd: done + 'Final review dispatched\nFinal: minor (deferred): x\n' })).final).toBe('review');
    expect(deriveWorkflow(input({ ledgerMd: done + 'Final: fixed stale cache — test RED→GREEN, suite 40/40\n' })).final).toBe('fix');
    expect(deriveWorkflow(input({ ledgerMd: done + 'Final review clean\n' })).final).toBe('done');
  });

  it('missing plan: tasks come from the ledger, warning set; missing ledger: warning set', () => {
    const w = deriveWorkflow(input({ planMd: null, ledgerMd: HEAD + 'Task 2: dispatched implementer\n' }));
    expect(st(w)).toBe('2:implement');
    expect(w.warning).toBe('Could not read the plan');
    expect(w.title).toBe('demo');
    const e = deriveWorkflow(input({ ledgerMd: null }));
    expect(e.warning).toBe('Could not read the ledger');
    expect(st(e)).toBe('1:queued 2:queued 3:queued 4:queued');
  });

  it('empty input never throws', () => {
    const w = deriveWorkflow(input({ planMd: '', ledgerMd: '', events: [] }));
    expect(w.tasks).toEqual([]);
  });

  it('running subagents override the ledger: implementer, reviewer, fixer, re-dispatched implementer', () => {
    const ledger = HEAD + 'Task 1: complete\nTask 3: review Needs fixes — x; fix round 1 dispatched\n';
    const w = deriveWorkflow(input({
      ledgerMd: ledger,
      events: [ev({ t: 'session.created', session: sess('running') }),
        spawn('a', 'Implement Task 2: Repo layer', '2026-09-30T10:02:30Z'),
        spawn('b', 'Implement Task 3 fix round 1'),
        spawn('c', 'Review Task 1'), // ledger says complete ⇒ stays done
      ],
    }));
    expect(st(w)).toBe('1:done 2:implement* 3:fix* 4:queued');
    expect(w.tasks[1].since).toBe('2026-09-30T10:02:30Z');
  });

  it('reviewer / fixer / final reviewer map to their stations', () => {
    const w = deriveWorkflow(input({
      ledgerMd: HEAD + 'Task 1: implementer DONE a\nTask 2: complete\nTask 3: complete\nTask 4: complete\n',
      events: [ev({ t: 'session.created', session: sess('running') }), spawn('a', 'Review Task 1'), spawn('f', 'Final whole-branch review')],
    }));
    expect(st(w)).toBe('1:review* 2:done 3:done 4:done');
    expect(w.final).toBe('review');
    expect(w.finalActive).toBe(true);
    const f = deriveWorkflow(input({ events: [ev({ t: 'session.created', session: sess('running') }), spawn('x', 'Fix Task 4 review findings')] }));
    expect(f.tasks[3]).toMatchObject({ station: 'fix', active: true });
  });

  it('a "Re-review" (or "Re-verify", "Re-implement") subagent plays the same role as the plain verb', () => {
    const w = deriveWorkflow(input({ ledgerMd: HEAD + 'Task 2: fix round 1/5 (1 addressed)\n',
      events: [ev({ t: 'session.created', session: sess('running') }), spawn('r', 'Re-review Task 2 fix round 1')] }));
    expect(w.tasks[1]).toMatchObject({ station: 'review', active: true });
    const v = deriveWorkflow(input({ events: [ev({ t: 'session.created', session: sess('running') }), spawn('v', 'Reverify Task 3')] }));
    expect(v.tasks[2]).toMatchObject({ station: 'review', active: true });
  });

  it('finished subagents are not active', () => {
    const w = deriveWorkflow(input({
      events: [ev({ t: 'session.created', session: sess('running') }), spawn('a', 'Implement Task 1'), ev({ t: 'agent.finished', sessionId: 's1', agentRef: 'sub:a' })],
    }));
    expect(w.tasks[0].active).toBe(false);
  });

  it('an implementer that handed back moves its task on to review (not back to the queue) until the ledger says more', () => {
    const fin = (r: string) => ev({ t: 'agent.finished', sessionId: 's1', agentRef: `sub:${r}` });
    const w = deriveWorkflow(input({ events: [ev({ t: 'session.created', session: sess('running') }), spawn('a', 'Implement Task 1: thing'), fin('a')] }));
    expect(w.tasks[0]).toMatchObject({ station: 'review', active: false });
    // A fixer that handed back: back to review too.
    const f = deriveWorkflow(input({ ledgerMd: HEAD + 'Task 2: fix round 1 dispatched\n',
      events: [ev({ t: 'session.created', session: sess('running') }), spawn('x', 'Fix Task 2 review findings'), fin('x')] }));
    expect(f.tasks[1]).toMatchObject({ station: 'review', active: false });
    // An implementer killed with its session (no hand-back) does not count as done implementing.
    const k = deriveWorkflow(input({ events: [ev({ t: 'session.created', session: sess('running') }), spawn('a', 'Implement Task 1'), ev({ t: 'session.updated', session: sess('suspended') })] }));
    expect(k.tasks[0].station).toBe('queued');
  });

  it('suspended session finishes agents left running in the log', () => {
    const w = deriveWorkflow(input({
      events: [ev({ t: 'session.created', session: sess('running') }), spawn('a', 'Implement Task 1'), ev({ t: 'session.updated', session: sess('suspended') })],
    }));
    expect(w.tasks[0].active).toBe(false);
  });

  it('inline: task-start without task-done is active implement while the session runs', () => {
    const events = [ev({ t: 'session.created', session: sess('running') }),
      bash('b1', 'scripts/task-start docs/plans/demo.md 1', '2026-09-30T10:01:00Z'),
      bash('b2', 'scripts/task-done docs/plans/demo.md 1 abc123 -- pnpm test'),
      bash('b3', 'bash ~/.claude/skills/executing-plans/scripts/task-start docs/plans/demo.md 2', '2026-09-30T10:03:00Z')];
    const w = deriveWorkflow(input({ ledgerMd: HEAD + 'Task 1: complete (commits a..b, tests: pnpm test → 5/5 pass)\n', events }));
    expect(st(w)).toBe('1:done 2:implement* 3:queued 4:queued');
    expect(w.tasks[1].since).toBe('2026-09-30T10:03:00Z');
    expect(w.mode).toBe('inline');
    const idle = deriveWorkflow(input({ ledgerMd: HEAD, events: [...events, ev({ t: 'session.updated', session: sess('idle') })] }));
    expect(idle.tasks[1]).toMatchObject({ station: 'implement', active: false });
  });

  it('final fix wordings map to fix', () => {
    const done = HEAD + 'Task 1: complete\nTask 2: complete\nTask 3: complete\nTask 4: complete\n';
    expect(deriveWorkflow(input({ ledgerMd: done + 'Final review Needs fixes — x; fix dispatched\n' })).final).toBe('fix');
    expect(deriveWorkflow(input({ ledgerMd: done + 'Final: fix round 1 dispatched\n' })).final).toBe('fix');
  });

  it('subtask "b: complete" (with trailing "review clean") still marks the parent task done', () => {
    const ledger = HEAD + [
      'Task 2: complete (commits x1..x2; content-only)',
      'Task 2: a: complete (commits x2..x3, 1-line regex fix + regression test)',
      'Task 2: b: Ruling R10: answered gates must clear slice',
      'Task 2: b: fix round 1/5 (6 addressed, 0 open)',
      'Task 2: b: complete (commits x3..x4, review clean after round 1)',
      'Task 2: b: minor (deferred): hasPendingGate clear rewrites all slice rows',
    ].join('\n');
    const w = deriveWorkflow(input({ ledgerMd: ledger }));
    expect(w.tasks.find((t) => t.n === 2)!.station).toBe('done');
  });

  it('agents whose description merely mentions "final" still go to their task', () => {
    const run = (d: string) => deriveWorkflow(input({ events: [ev({ t: 'session.created', session: sess('running') }), spawn('z', d)] }));
    const a = run('Implement Task 3: final cleanup');
    expect(a.tasks[2]).toMatchObject({ station: 'implement', active: true });
    expect(a.finalActive).toBe(false);
    const b = run('Fix Task 4 final review findings');
    expect(b.tasks[3]).toMatchObject({ station: 'fix', active: true });
    expect(b.final).toBe('none');
    expect(b.finalActive).toBe(false);
  });
});
