import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import type { AgentRef, AppEvent, AppEventBody, SessionDTO, SessionLineDTO } from '@af/shared';
import { bashWrites, branchOf, branchesOf, carryOver, deriveSessionLine, outcomeOf, type LedgerInput, type LineInput } from '../../src/workflow/derive-line.ts';
import { nextShellCwd, parseBacklog } from '../../src/workflow/line-sources.ts';
import { matchBacklogItems } from '../../src/workflow/work-units.ts';

const CWD = '/r';
let seq = 0;
const ev = (b: AppEventBody, at = `2026-09-30T10:${String(seq % 60).padStart(2, '0')}:00Z`): AppEvent => ({ ...b, seq: ++seq, at } as AppEvent);
const sess = (state: SessionDTO['state']): SessionDTO => ({
  id: 's1', projectId: 'p', sliceId: null, cwd: CWD, claudeSessionId: null, runner: 'cli', state, title: 't',
  tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false,
  createdAt: '2026-09-30T09:00:00Z', updatedAt: '2026-09-30T09:00:00Z',
});
const tool = (name: string, input: Record<string, unknown>, agentRef: AgentRef = 'main') =>
  ev({ t: 'tool.called', sessionId: 's1', agentRef, toolUseId: `t${seq}`, name, input });
const skill = (s: string, args?: string) => tool('Skill', args ? { skill: s, args } : { skill: s });
const write = (file_path: string, agentRef: AgentRef = 'main') => tool('Write', { file_path }, agentRef);
const bash = (command: string) => tool('Bash', { command });
const rep = (tool: 'step' | 'tasks' | 'task', input: Record<string, unknown>) => ev({ t: 'line.reported', sessionId: 's1', tool, input });
const user = (text: string) => ev({ t: 'message.user', sessionId: 's1', text, imageCount: 0 });
const spawn = (id: string, description: string, kind = 'general-purpose') =>
  ev({ t: 'agent.spawned', sessionId: 's1', agentRef: `sub:${id}`, parentRef: 'main', kind, description });
const running = () => ev({ t: 'session.created', session: sess('running') });
const idle = () => ev({ t: 'session.updated', session: sess('idle') });
const SPEC = '/r/docs/specs/2026-09-30-a.md';
const PLAN = '/r/docs/plans/2026-09-30-a.md';
const PLAN_MD = '# A plan\n\n**Spec:** `docs/specs/2026-09-30-a.md`\n\n### Task 1: One\n\n### Task 2: Two\n';
const LEDGER = '/r/.superpowers/sdd/2026-09-30-a';
const ledger = (md: string | null, firstSeq: number, over: Partial<LedgerInput> = {}): LedgerInput =>
  ({ dir: LEDGER, planPath: PLAN, md: md === null ? null : `# SDD ledger — plan: docs/plans/2026-09-30-a.md\n\n${md}`, firstSeq, gone: false, ...over });
const input = (events: AppEvent[], over: Partial<LineInput> = {}): LineInput => ({
  sessionId: 's1', cwd: CWD, events, files: { [SPEC]: '# A spec', [PLAN]: PLAN_MD }, ledgers: [], prev: null, now: '2026-09-30T11:00:00Z', ...over,
});
const u = (l: SessionLineDTO, id: string) => l.units.find((x) => x.id === id)!;
const brief = (l: SessionLineDTO) => l.units.map((x) => `${x.id}@${x.station}:${x.state}`);

describe('outcomeOf', () => {
  it('only at command position', () => {
    expect(outcomeOf('cd /r && pnpm release:local 2>&1 | tail -5')).toBe('released');
    expect(outcomeOf('git status && git merge --no-ff feat/x -m "m"')).toBe('merged');
    expect(outcomeOf('git -C /r merge feat/x')).toBe('merged');
    expect(outcomeOf('gh pr create --fill')).toBe('pr');
    expect(outcomeOf('git push -u origin feat/x')).toBe('pr');
    expect(outcomeOf('grep -n "release:local|git merge" x.md')).toBeNull();
    expect(outcomeOf('echo "gh pr create"')).toBeNull();
    expect(outcomeOf('pnpm test')).toBeNull();
  });
  it('a merge loop is a merge naming each branch', () => {
    const loop = 'cd wt && for b in feat/a origin/fix/b; do git merge -q --no-ff --no-edit $b 2>&1 | grep -i conflict; done; git log -1';
    expect(outcomeOf(loop)).toBe('merged');
    expect(branchesOf(loop, 'merged')).toEqual(['feat/a', 'origin/fix/b']);
    expect(branchOf(loop, 'merged')).toBe('feat/a');
    expect(outcomeOf('for f in a b; do echo "git merge $f"; done')).toBeNull();
  });
  it('git merge-base / merge-tree are not merges; an octopus merge names every branch', () => {
    expect(outcomeOf('git merge-base --is-ancestor d2518fe origin/release/staging && echo yes')).toBeNull();
    expect(outcomeOf('git -C ~/.agent-factory/app merge-base --is-ancestor 4f13bc0 HEAD')).toBeNull();
    expect(outcomeOf('git merge-tree --write-tree --name-only origin/release/staging origin/feat/x | sed -n 2,20p')).toBeNull();
    expect(branchesOf('git merge -q --no-edit fix/a fix/b feat/c 2>&1|tail -2', 'merged')).toEqual(['fix/a', 'fix/b', 'feat/c']);
    expect(branchesOf('git merge --no-ff -m "Merge x" feat/a 2>&1 | tail -3', 'merged')).toEqual(['feat/a']);
  });
});

describe('deriveSessionLine', () => {

  it('chat session: only idea:0 "Discussion", mode chat', () => {
    const l = deriveSessionLine(input([running(), user('hello')]));
    expect(brief(l)).toEqual(['idea:0@brainstorm:active']);
    expect(u(l, 'idea:0').title).toBe('Discussion');
    console.log(JSON.stringify(l)); expect(l.mode).toBe('chat');
    expect(deriveSessionLine(input([])).units.map((x) => x.id)).toEqual(['idea:0']);
  });

  it('idea titles: args, else last user message, else "Ý tưởng k"; latest idea active while running', () => {
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'Add git branch'), user('second thing please'),
      skill('superpowers:brainstorming'), skill('superpowers:brainstorming')]));
    expect(l.units.map((x) => x.title)).toEqual(['Add git branch', 'second thing please', 'Idea 3']);
    expect(brief(l)).toEqual(['idea:1@brainstorm:waiting', 'idea:2@brainstorm:waiting', 'idea:3@brainstorm:active']);
    expect(l.mode).toBe('superpowers');
    expect(u(deriveSessionLine(input([running(), skill('superpowers:brainstorming'), idle()])), 'idea:1').state).toBe('waiting');
  });

  it('spec → idea of its segment; plan → spec via **Spec:**; plan waiting as planned', () => {
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'), write(SPEC),
      skill('superpowers:writing-plans'), write(PLAN), idle()]));
    expect(brief(l)).toEqual(['idea:1@brainstorm:done', `spec:${SPEC}@spec:done`, `plan:${PLAN}@planned:waiting`]);
    expect(u(l, `spec:${SPEC}`)).toMatchObject({ parentId: 'idea:1', rootId: 'idea:1', title: 'A spec', path: SPEC });
    expect(u(l, `plan:${PLAN}`)).toMatchObject({ parentId: `spec:${SPEC}`, rootId: 'idea:1', title: 'A plan' });
  });

  it('plan being written is active at the plan station; spec without plan waits on the spec belt', () => {
    const l1 = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'), write(SPEC)]));
    expect(u(l1, `spec:${SPEC}`)).toMatchObject({ station: 'spec', state: 'waiting' });
    const l2 = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'), write(SPEC), skill('superpowers:writing-plans'), write(PLAN)]));
    expect(u(l2, `plan:${PLAN}`)).toMatchObject({ station: 'plan', state: 'active' });
  });

  it('writing-plans running before the plan file exists: the spec is being planned (active at the plan station)', () => {
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'), write(SPEC), skill('superpowers:writing-plans')]));
    expect(u(l, `spec:${SPEC}`)).toMatchObject({ station: 'plan', state: 'active' });
    expect(l.workers[0]).toMatchObject({ ref: 'main', station: 'plan', active: true });
    // The turn ends before the plan is written: back on the spec belt, waiting.
    const idleL = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'), write(SPEC), skill('superpowers:writing-plans'), idle()]));
    expect(u(idleL, `spec:${SPEC}`)).toMatchObject({ station: 'spec', state: 'waiting' });
  });

  it('Orchestration steers while its subagents run and while it picks up a hand-back (no dead gap)', () => {
    const turnEnd = () => ev({ t: 'turn.finished', sessionId: 's1', usage: { input: 0, output: 0 } as never, costUsd: null, durationMs: 1, isError: false });
    const fin = (r: string) => ev({ t: 'agent.finished', sessionId: 's1', agentRef: `sub:${r}` });
    const base = [running(), spawn('r', 'Review Task 3 (spec + quality)'), turnEnd(), idle()];
    const main = (evs: AppEvent[]) => deriveSessionLine(input(evs)).workers.find((w) => w.ref === 'main')!;
    expect(main(base)).toMatchObject({ active: true, description: 'Waiting on subagent' });
    // The reviewer handed back; main wakes up on it a few seconds later.
    expect(main([...base, fin('r')])).toMatchObject({ active: true, description: 'Receiving result' });
    // Main took it and ended its turn again: really idle now.
    expect(main([...base, fin('r'), ev({ t: 'session.updated', session: sess('running') }), turnEnd(), idle()])).toMatchObject({ active: false, description: 'Idle' });
    // A suspended session never picks anything up.
    expect(main([...base, fin('r'), ev({ t: 'session.updated', session: sess('suspended') })])).toMatchObject({ active: false });
  });

  it('AI-DLC docs: a unit intent.md is the spec, its commit is no code, writing-plans sits at Plan', () => {
    // WEB-328: spec written as an AI-DLC unit in a sibling worktree, committed, then writing-plans.
    const unit = '/r/aidlc-docs/construction/UNIT-07-metric-catalog';
    const evs = [running(), skill('superpowers:brainstorming', 'A'), write(`${unit}/intent.md`),
      write(`${unit}/functional-design/functional-design.md`), write(`${unit}/audit/audit.md`),
      bash(`cd /r && git add aidlc-docs/construction/UNIT-07-metric-catalog && git commit -q -m "docs: UNIT-07"`),
      skill('superpowers:writing-plans')];
    const files = { [`${unit}/intent.md`]: '# UNIT-07 Metric Catalog' };
    const l = deriveSessionLine(input(evs, { files }));
    expect(brief(l)).toEqual(['idea:1@brainstorm:done', `spec:${unit}/intent.md@plan:active`]);
    expect(u(l, `spec:${unit}/intent.md`).title).toBe('UNIT-07 Metric Catalog');
    // The unit's plans/ file is its plan: split into tasks like a docs/plans one.
    const plan = `${unit}/plans/code-generation-plan.md`;
    const withPlan = deriveSessionLine(input([...evs, write(plan)], { files: { ...files, [plan]: '# UNIT-07 plan\n\n## Task 1: One\n\n## Task 2: Two\n' } }));
    expect(u(withPlan, `plan:${plan}`)).toMatchObject({ parentId: `spec:${unit}/intent.md`, station: 'plan' });
  });

  it('plan whose **Spec:** does not match falls back to the latest spec of the segment, else the idea', () => {
    const other = '/r/docs/plans/b.md';
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'), write(SPEC), write(other)],
      { files: { [SPEC]: '# A spec', [other]: '# B plan\n**Spec:** docs/specs/nope.md' } }));
    expect(u(l, `plan:${other}`).parentId).toBe(`spec:${SPEC}`);
    const l2 = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'), write(other)], { files: { [other]: '# B plan' } }));
    expect(u(l2, `plan:${other}`).parentId).toBe('idea:1');
  });

  it('outputs before any brainstorming hang off idea:0', () => {
    const l = deriveSessionLine(input([running(), write(SPEC)]));
    expect(u(l, `spec:${SPEC}`).parentId).toBe('idea:0');
    expect(u(l, 'idea:0').state).toBe('done');
  });

  it('reads never create units', () => {
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'), tool('Read', { file_path: SPEC }),
      ev({ t: 'files.touched', sessionId: 's1', agentRef: 'main', paths: [SPEC, PLAN] })]));
    expect(l.units.map((x) => x.id)).toEqual(['idea:1']);
  });

  it('build: ledger tasks become task units under the plan; plan consumed', () => {
    const events = [running(), skill('superpowers:brainstorming', 'A'), write(SPEC), write(PLAN), skill('superpowers:subagent-driven-development')];
    const first = seq + 1;
    events.push(bash('bash scripts/sdd-workspace docs/plans/2026-09-30-a.md'), spawn('i2', 'Implement Task 2: Two'));
    const l = deriveSessionLine(input(events, { ledgers: [ledger('Task 1: complete (commits a..b, review clean after 1 fix round)\nTask 1: fix round 1/5\n', first)] }));
    // A fix-round count noted after "complete" does not reopen the task (only a fix dispatch would).
    expect(u(l, `plan:${PLAN}`)).toMatchObject({ state: 'done', total: 2, doneCount: 1 });
    expect(u(l, `task:${PLAN}#1`)).toMatchObject({ kind: 'task', parentId: `plan:${PLAN}`, rootId: 'idea:1', station: 'assemble', fixRounds: 1 });
    expect(u(l, `task:${PLAN}#2`)).toMatchObject({ station: 'implement', state: 'active', title: 'Two' });
    expect(l.units.some((x) => x.kind === 'rocket')).toBe(false);
    expect(l.recent.at(-1)).toBe('Task 1: fix round 1/5');
  });

  it('build segments isolate plans', () => {
    const planB = '/r/docs/plans/b.md', ledgerB = '/r/.superpowers/sdd/b';
    const events = [running(), skill('superpowers:brainstorming', 'A'), write(PLAN)];
    const firstA = seq + 1;
    events.push(bash('scripts/sdd-workspace docs/plans/2026-09-30-a.md'), spawn('a3', 'Implement Task 1: One'), ev({ t: 'agent.finished', sessionId: 's1', agentRef: 'sub:a3' }));
    events.push(skill('superpowers:brainstorming', 'B'), write(planB));
    const firstB = seq + 1;
    events.push(bash('scripts/sdd-workspace docs/plans/b.md'), spawn('b1', 'Implement Task 1: Bee'));
    const l = deriveSessionLine(input(events, {
      files: { [PLAN]: PLAN_MD, [planB]: '# B plan\n\n### Task 1: Bee\n' },
      ledgers: [ledger('', firstA), { dir: ledgerB, planPath: planB, md: '# SDD ledger — plan: docs/plans/b.md\n', firstSeq: firstB, gone: false }],
    }));
    expect(u(l, `task:${PLAN}#1`).state).toBe('waiting');
    expect(u(l, `task:${planB}#1`)).toMatchObject({ state: 'active', rootId: 'idea:2' });
  });

  it('final review dispatched before the last task closes ⇒ rocket at final, active while the final reviewer runs; the controller-run task is at implement', () => {
    const md = 'Task 1: complete\nTask 2: Steps 1–4 run by controller — tests ok\nFinal review: dispatched (abc..def, opus)\n';
    const base = [running(), skill('superpowers:brainstorming', 'A'), write(SPEC), write(PLAN)];
    const first = seq + 1;
    base.push(bash('scripts/sdd-workspace docs/plans/2026-09-30-a.md'), spawn('f', 'Final whole-branch review A'));
    const l = deriveSessionLine(input(base, { ledgers: [ledger(md, first)] }));
    expect(u(l, `rocket:${PLAN}`)).toMatchObject({ station: 'final', state: 'active' });
    expect(u(l, `task:${PLAN}#2`)).toMatchObject({ station: 'implement' });
    expect(l.workers.some((w) => w.ref === 'sub:f')).toBe(false); // the final reviewer is the rocket's machine, not a stray worker
  });

  it('assembly: all tasks done → rocket at final; finishing → finish; outcome → delivered (strongest wins)', () => {
    const done = 'Task 1: complete\nTask 2: complete\n';
    const base = [running(), skill('superpowers:brainstorming', 'A'), write(SPEC), write(PLAN)];
    const first = seq + 1;
    base.push(bash('scripts/sdd-workspace docs/plans/2026-09-30-a.md'));
    const l1 = deriveSessionLine(input(base, { ledgers: [ledger(done, first)] }));
    expect(u(l1, `rocket:${PLAN}`)).toMatchObject({ kind: 'rocket', parentId: `plan:${PLAN}`, station: 'final', total: 2, doneCount: 2, title: 'A plan' });
    expect(u(l1, `task:${PLAN}#1`)).toMatchObject({ station: 'assemble', state: 'done' });
    const withFinish = [...base, skill('superpowers:finishing-a-development-branch')];
    expect(u(deriveSessionLine(input(withFinish, { ledgers: [ledger(done, first)] })), `rocket:${PLAN}`).station).toBe('finish');
    expect(u(deriveSessionLine(input(base, { ledgers: [ledger(done + 'Final review clean\n', first)] })), `rocket:${PLAN}`).station).toBe('finish');
    const shipped = [...withFinish, bash('cd /r && git merge --no-ff feat/a'), bash('pnpm release:local')];
    expect(u(deriveSessionLine(input(shipped, { ledgers: [ledger(done, first)] })), `rocket:${PLAN}`))
      .toMatchObject({ station: 'delivered', state: 'done', outcome: 'released' });
  });

  it('rocket left at finish when the next idea starts is kept', () => {
    const events = [running(), skill('superpowers:brainstorming', 'A'), write(PLAN)];
    const first = seq + 1;
    events.push(bash('scripts/sdd-workspace docs/plans/2026-09-30-a.md'), skill('superpowers:finishing-a-development-branch'), skill('superpowers:brainstorming', 'B'));
    const l = deriveSessionLine(input(events, { ledgers: [ledger('Task 1: complete\nTask 2: complete\n', first)] }));
    expect(u(l, `rocket:${PLAN}`)).toMatchObject({ station: 'delivered', outcome: 'kept' });
  });

  it('outcome only at command position', () => {
    const events = [running(), skill('superpowers:brainstorming', 'A'), write('/r/src/x.ts'), bash('grep -rn "release:local" docs')];
    expect(deriveSessionLine(input(events)).units.some((x) => x.kind === 'rocket')).toBe(false);
  });

  it('gone ledger reuses prev task units', () => {
    const events = [running(), skill('superpowers:brainstorming', 'A'), write(PLAN)];
    const first = seq + 1;
    events.push(bash('scripts/sdd-workspace docs/plans/2026-09-30-a.md'));
    const prev = deriveSessionLine(input(events, { ledgers: [ledger('Task 1: complete\nTask 2: complete\n', first)] }));
    const l = deriveSessionLine(input(events, { ledgers: [ledger(null, first, { gone: true })], prev }));
    expect(u(l, `rocket:${PLAN}`)).toMatchObject({ total: 2, doneCount: 2 });
    expect(u(l, `task:${PLAN}#2`).state).toBe('done');
    const noPrev = deriveSessionLine(input(events, { ledgers: [ledger(null, first, { gone: true })] }));
    expect(u(noPrev, `rocket:${PLAN}`)).toMatchObject({ total: 0, doneCount: 0 });
  });

  it('bounded idea: code edits without spec/plan → task at implement → rocket on release', () => {
    const events = [running(), skill('superpowers:brainstorming', 'Git branch'), user('duyệt'), write('/r/agent-factory-x/src/branch.ts'),
      write('/Users/me/.claude/memory/x.md')];
    const l = deriveSessionLine(input(events));
    expect(brief(l)).toEqual(['idea:1@brainstorm:done', 'task:idea:1@implement:active']);
    const shipped = deriveSessionLine(input([...events, bash('pnpm release:local 2>&1 | tail -8')]));
    expect(brief(shipped)).toEqual(['idea:1@brainstorm:done', 'rocket:idea:1@delivered:done']);
    expect(u(shipped, 'rocket:idea:1')).toMatchObject({ outcome: 'released', title: 'Git branch', parentId: 'idea:1' });
  });

  it('bounded idea committed on the main line (main checkout, base branch) ships as kept; a later release upgrades it', () => {
    const events = [running(), skill('superpowers:brainstorming', 'Fix'), write('/r/src/a.ts')];
    const kept = deriveSessionLine(input([...events, bash('git add src/a.ts && git commit -q -m "fix: a"')]));
    expect(brief(kept)).toEqual(['idea:1@brainstorm:done', 'rocket:idea:1@delivered:done']);
    expect(u(kept, 'rocket:idea:1').outcome).toBe('kept');
    const sub = deriveSessionLine(input([...events, bash('cd /r/agent-factory && git commit -m "fix: a"')]));   // a repo below the cwd
    expect(u(sub, 'rocket:idea:1').outcome).toBe('kept');
    const rel = deriveSessionLine(input([...events, bash('git commit -am fix'), bash('pnpm release:local')]));
    expect(u(rel, 'rocket:idea:1').outcome).toBe('released');
  });
  it('a commit on a feature branch or in a linked worktree does not ship the bounded idea', () => {
    const base = [running(), skill('superpowers:brainstorming', 'Fix')];
    const feat = deriveSessionLine(input([...base, bash('git checkout -b feat/x'), write('/r/src/a.ts'), bash('git commit -am wip')]));
    expect(brief(feat)).toEqual(['idea:1@brainstorm:done', 'task:idea:1@implement:active']);
    const wt = deriveSessionLine(input([...base, bash('git worktree add /r/.worktrees/x -b fix/x'), write('/r/.worktrees/x/src/a.ts'),
      bash('cd /r/.worktrees/x && git commit -am wip')]));
    expect(wt.units.some((x) => x.kind === 'rocket')).toBe(false);
    const early = deriveSessionLine(input([...base, bash('git commit -am "docs"'), write('/r/src/a.ts')]));   // committed before the edit
    expect(brief(early)).toEqual(['idea:1@brainstorm:done', 'task:idea:1@implement:active']);
  });
  it('bounded idea: a code review moves the task to review, edits after it to fix, the next review back to review', () => {
    const events = [running(), skill('superpowers:brainstorming', 'Fix'), write('/r/src/a.ts')];
    const st = (more: AppEvent[]) => u(deriveSessionLine(input([...events, ...more])), 'task:idea:1').station;
    expect(st([skill('code-review')])).toBe('review');
    expect(st([skill('superpowers:requesting-code-review')])).toBe('review');
    expect(st([spawn('r', 'Review the a.ts fix', 'superpowers:code-reviewer')])).toBe('review');
    expect(st([skill('code-review'), write('/r/src/a.ts')])).toBe('fix');
    expect(st([skill('code-review'), write('/r/src/a.ts'), skill('code-review')])).toBe('review');
    const l = deriveSessionLine(input([...events, spawn('r', 'Review the a.ts fix', 'superpowers:code-reviewer')]));
    expect(l.units.filter((x) => x.kind === 'task').map((x) => x.id)).toEqual(['task:idea:1']);   // the reviewer is no task of its own
    expect(st([spawn('r', 'Review Task 5 (spec + quality)')])).toBe('implement');   // an SDD task reviewer belongs to its ledger
    const done = deriveSessionLine(input([...events, skill('code-review'), bash('git commit -am fix')]));
    expect(u(done, 'rocket:idea:1')).toMatchObject({ station: 'delivered', outcome: 'kept' });
  });

  it('workers: running subagents not bound to a task sit at the newest active unit; asks likewise', () => {
    const events = [running(), skill('superpowers:brainstorming', 'A'), spawn('x', 'Explore sidebar', 'Explore'),
      ev({ t: 'interaction.raised', interaction: { id: 'q1', kind: 'question', projectId: 'p', sliceId: null, sessionId: 's1', agentRef: 'main', payload: {} as never, status: 'pending', answer: null, createdAt: '', answeredAt: null } })];
    const l = deriveSessionLine(input(events));
    expect(l.workers.filter((w) => w.ref !== 'main')).toEqual([{ ref: 'sub:x', role: 'Explorer', description: 'Explore sidebar', station: 'brainstorm' }]);
    expect(l.asks).toEqual([{ station: 'brainstorm', count: 1 }]);
    const resolved = deriveSessionLine(input([...events, ev({ t: 'agent.finished', sessionId: 's1', agentRef: 'sub:x' }),
      ev({ t: 'interaction.resolved', interaction: { id: 'q1', kind: 'question', projectId: 'p', sliceId: null, sessionId: 's1', agentRef: 'main', payload: {} as never, status: 'answered', answer: null, createdAt: '', answeredAt: '' } })]));
    expect(resolved.workers.filter((w) => w.ref !== 'main')).toEqual([]);
    expect(resolved.asks).toEqual([]);
  });

  it('recent: lifecycle lines when nothing is building', () => {
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'), write(SPEC), write(PLAN)]));
    expect(l.recent).toEqual(['💡 A', '📄 A spec', '📋 A plan']);
  });

  it('never throws on junk', () => {
    const junk = [ev({ t: 'tool.called', sessionId: 's1', agentRef: 'main', toolUseId: 'j', name: 'Skill', input: { skill: 42 } as never }),
      ev({ t: 'tool.called', sessionId: 's1', agentRef: 'main', toolUseId: 'k', name: 'Write', input: {} })];
    expect(() => deriveSessionLine(input(junk, { files: {} }))).not.toThrow();
  });
});

describe('outcome attribution (fix round 1)', () => {
  const PB = '/r/docs/plans/b.md', LB = '/r/.superpowers/sdd/b';
  const two = (extra: AppEvent[] = []) => {
    const events = [running(), skill('superpowers:brainstorming', 'A'), write(PLAN)];
    const fa = seq + 1;
    events.push(bash('scripts/sdd-workspace docs/plans/2026-09-30-a.md'), spawn('a', 'Implement Task 2: Two'), ev({ t: 'agent.finished', sessionId: 's1', agentRef: 'sub:a' }), write(PB));
    const fb = seq + 1;
    events.push(bash('scripts/sdd-workspace docs/plans/b.md'), spawn('b', 'Implement Task 1: Bee'), ev({ t: 'agent.finished', sessionId: 's1', agentRef: 'sub:b' }), ...extra);
    const run = (more: AppEvent[]) => deriveSessionLine(input([...events, ...more], {
      files: { [PLAN]: PLAN_MD, [PB]: '# B plan\n\n### Task 1: Bee\n' },
      ledgers: [ledger('Task 1: complete\nTask 2: complete\n', fa), { dir: LB, planPath: PB, md: '# SDD ledger — plan: docs/plans/b.md\nTask 1: complete\n', firstSeq: fb, gone: false }],
    }));
    return run;
  };
  it('two rockets in one idea: oldest without outcome gets it', () => {
    const run = two();
    const l1 = run([bash('git merge --no-ff feat/a')]);
    expect(u(l1, `rocket:${PLAN}`)).toMatchObject({ station: 'delivered', outcome: 'merged' });
    expect(u(l1, `rocket:${PB}`).station).not.toBe('delivered');
    const l2 = run([bash('git merge --no-ff feat/a'), bash('pnpm release:local')]);
    expect(u(l2, `rocket:${PB}`)).toMatchObject({ station: 'delivered', outcome: 'released' });
    expect(u(l2, `rocket:${PLAN}`).outcome).toBe('merged');
  });
  it('push mid-build does not deliver the rocket', () => {
    const events = [running(), skill('superpowers:brainstorming', 'A'), write(PLAN)];
    const first = seq + 1;
    events.push(bash('scripts/sdd-workspace docs/plans/2026-09-30-a.md'), spawn('a', 'Implement Task 1: One'), bash('git push -u origin feat/x'),
      spawn('b', 'Implement Task 2: Two'), ev({ t: 'agent.finished', sessionId: 's1', agentRef: 'sub:b' }));
    const l = deriveSessionLine(input(events, { ledgers: [ledger('Task 1: complete\nTask 2: complete\n', first)] }));
    expect(u(l, `rocket:${PLAN}`)).toMatchObject({ station: 'final' });
    expect(u(l, `rocket:${PLAN}`).outcome).toBeUndefined();
  });
  it('a push in the next idea does not touch the previous idea rocket (kept)', () => {
    const events = [running(), skill('superpowers:brainstorming', 'A'), write(PLAN)];
    const first = seq + 1;
    events.push(bash('scripts/sdd-workspace docs/plans/2026-09-30-a.md'), skill('superpowers:finishing-a-development-branch'),
      skill('superpowers:brainstorming', 'B'), bash('git push -u origin feat/b'));
    const l = deriveSessionLine(input(events, { ledgers: [ledger('Task 1: complete\nTask 2: complete\n', first)] }));
    expect(u(l, `rocket:${PLAN}`)).toMatchObject({ station: 'delivered', outcome: 'kept' });
  });
  it('finishing in a later plan segment does not move an earlier rocket', () => {
    const run = two();
    const l = run([skill('superpowers:finishing-a-development-branch')]);
    expect(u(l, `rocket:${PB}`).station).toBe('finish');
    expect(u(l, `rocket:${PLAN}`).station).toBe('final');
  });
  it('bounded edit under src/docs counts as code', () => {
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'), write('/r/src/docs/x.ts')]));
    expect(brief(l)).toEqual(['idea:1@brainstorm:done', 'task:idea:1@implement:active']);
  });

  it('carryOver keeps tasks/rocket of a plan whose ledger vanished before a restart', () => {
    const P = 'plan:/r/p.md';
    const prev: SessionLineDTO = { sessionId: 's1', mode: 'superpowers', workers: [], asks: [], recent: [], warning: null, updatedAt: '', units: [
      { id: P, kind: 'plan', title: 'P', parentId: 'idea:1', rootId: 'idea:1', station: 'planned', state: 'done', since: null, total: 1, doneCount: 1 },
      { id: 'task:/r/p.md#1', kind: 'task', title: 'One', parentId: P, rootId: 'idea:1', station: 'implement', state: 'active', since: null },
      { id: 'rocket:/r/p.md', kind: 'rocket', title: 'P', parentId: P, rootId: 'idea:1', station: 'delivered', state: 'done', since: null, outcome: 'released' },
    ] };
    const next: SessionLineDTO = { ...prev, units: [{ ...prev.units[0], state: 'waiting', total: undefined, doneCount: undefined }] };
    const out = carryOver(next, prev);
    expect(out.units.map((x) => x.id)).toEqual([P, 'task:/r/p.md#1', 'rocket:/r/p.md']);
    expect(out.units[0]).toMatchObject({ state: 'done', total: 1, doneCount: 1 });
    expect(out.units[1]).toMatchObject({ station: 'assemble', state: 'done', since: null });
    expect(out.units[2].outcome).toBe('released');
    expect(carryOver(next, null)).toBe(next);
  });

describe('final-review fixes', () => {
  it('F1: a later plan build spawned before its ledger is referenced does not leak into the previous plan', () => {
    const PB = '/r/docs/plans/b.md', LB = '/r/.superpowers/sdd/b';
    const events = [running(), skill('superpowers:brainstorming', 'A'), write(PLAN)];
    const fa = seq + 1;
    events.push(bash('scripts/sdd-workspace docs/plans/2026-09-30-a.md'), spawn('a1', 'Implement Task 1: One'), ev({ t: 'agent.finished', sessionId: 's1', agentRef: 'sub:a1' }),
      spawn('a2', 'Implement Task 2: Two'), ev({ t: 'agent.finished', sessionId: 's1', agentRef: 'sub:a2' }),
      skill('superpowers:finishing-a-development-branch'), bash('git merge --no-ff feat/a'), bash('pnpm release:local'),
      skill('superpowers:brainstorming', 'B'), write(PB), spawn('b1', 'Implement Task 1: Bee'));
    const fb = seq + 1;
    events.push(bash('scripts/sdd-workspace docs/plans/b.md'));
    const l = deriveSessionLine(input(events, {
      files: { [PLAN]: PLAN_MD, [PB]: '# B plan\n\n### Task 1: Bee\n' },
      ledgers: [ledger('Task 1: complete\nTask 2: complete\n', fa), { dir: LB, planPath: PB, md: '# SDD ledger — plan: docs/plans/b.md\nTask 1: dispatched implementer\n', firstSeq: fb, gone: false }],
    }));
    expect(u(l, `rocket:${PLAN}`)).toMatchObject({ station: 'delivered', outcome: 'released' });
    expect(u(l, `task:${PLAN}#1`).state).toBe('done');
  });

  it('F2 (sources): TaskCreate/TodoWrite in an SDD idea with ledger tasks do not duplicate them', () => {
    const events = [running(), skill('superpowers:brainstorming', 'A'), write(SPEC), write(PLAN), skill('superpowers:subagent-driven-development')];
    const first = seq + 1;
    events.push(bash('bash scripts/sdd-workspace docs/plans/2026-09-30-a.md'),
      tool('TaskCreate', { subject: 'Task 1: One' }), tool('TaskUpdate', { taskId: '1', status: 'in_progress' }),
      tool('TodoWrite', { todos: [{ content: 'Task 2: Two', status: 'pending' }] }), spawn('i1', 'Implement Task 1: One'));
    const l = deriveSessionLine(input(events, { ledgers: [ledger('Task 1: dispatched implementer\n', first)] }));
    expect(l.units.filter((x) => x.kind === 'task').map((x) => x.id)).toEqual([`task:${PLAN}#1`, `task:${PLAN}#2`]);
  });

  it('F4: idea title skips one-word replies', () => {
    const l = deriveSessionLine(input([running(), user('Add a git branch chip to the sidebar'), user('A'), skill('superpowers:brainstorming'),
      user('duyệt'), skill('superpowers:brainstorming')]));
    expect(l.units.map((x) => x.title)).toEqual(['Add a git branch chip to the sidebar', 'Idea 2']);
  });
});
});

describe('implicit ideas, Bash edits, main worker (session "MCP connect")', () => {
  const heredocTest = "cd /r/af-x/packages/ui && cat > test/reduce-mcp.test.ts <<'EOF'\nimport { a } from 'b';\nconst f = (x: number) => x > 1;\nEOF";

  it('after a delivered rocket, the next substantive user message opens an implicit idea', () => {
    const base = [running(), skill('superpowers:brainstorming', 'Support .mcp.json'), write('/r/af-x/src/projectMcp.ts'),
      bash('cd /r/agent-factory; pnpm release:local > /tmp/af-rel.log 2>&1'),
      user('Show MCP connection status ở thanh trên cùng, cạnh chữ Đã kết nối'), user('duyệt')];
    // Only talk so far (reading code): no new idea yet, the running main agent is shown as a worker.
    const l = deriveSessionLine(input([...base, bash('cd /r/af-x && sed -n 1,40p src/x.ts')]));
    expect(brief(l)).toEqual(['idea:1@brainstorm:done', 'rocket:idea:1@delivered:done']);
    expect(l.workers.map((w) => w.ref)).toEqual(['main']); // main is the only worker
    // First real work opens the implicit idea, titled by the last substantive message.
    const coding = deriveSessionLine(input([...base, bash(heredocTest)]));
    expect(brief(coding)).toEqual(['idea:1@brainstorm:done', 'rocket:idea:1@delivered:done', 'idea:2@brainstorm:done', 'task:idea:2@implement:active']);
    expect(u(coding, 'idea:2').title.startsWith('Show MCP connection status ở thanh trên cùng')).toBe(true);
    expect(u(coding, 'task:idea:2')).toMatchObject({ parentId: 'idea:2' });
    expect(coding.workers.filter((w) => w.ref !== 'main')).toEqual([]);
    expect(u(coding, 'rocket:idea:1').outcome).toBe('released');
  });

  it('delivery instructions after finishing keep their outcome on the finished rocket (no implicit idea without work)', () => {
    const events = [running(), skill('superpowers:brainstorming', 'A'), write(PLAN)];
    const first = seq + 1;
    events.push(bash('scripts/sdd-workspace docs/plans/2026-09-30-a.md'), skill('superpowers:finishing-a-development-branch'),
      user('merge về main rồi chạy release:local luôn'), bash('git merge --no-ff feat/a'), bash('pnpm release:local'));
    const l = deriveSessionLine(input(events, { ledgers: [ledger('Task 1: complete\nTask 2: complete\n', first)] }));
    expect(u(l, `rocket:${PLAN}`)).toMatchObject({ station: 'delivered', outcome: 'released' });
    expect(l.units.filter((x) => x.kind === 'idea')).toHaveLength(1);
  });

  it('a short reply after delivery does not open an idea; the running main agent shows as a worker', () => {
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'), write('/r/src/a.ts'), bash('pnpm release:local'), user('duyệt')]));
    expect(l.units.filter((x) => x.kind === 'idea')).toHaveLength(1);
    expect(l.workers).toEqual([{ ref: 'main', role: 'Orchestration', description: 'Working', station: 'delivered', active: true }]);
  });

  it('the coordinator is always a worker; active mirrors whether main is running', () => {
    const busy = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A')]));
    expect(busy.workers).toEqual([{ ref: 'main', role: 'Orchestration', description: 'Working', station: 'brainstorm', active: true }]);
    const idleLine = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'), idle()]));
    expect(idleLine.workers).toEqual([{ ref: 'main', role: 'Orchestration', description: 'Idle', station: 'brainstorm', active: false }]);
  });

  it('an implicit idea after finishing without an outcome leaves the previous rocket kept', () => {
    const events = [running(), skill('superpowers:brainstorming', 'A'), write(PLAN)];
    const first = seq + 1;
    events.push(bash('scripts/sdd-workspace docs/plans/2026-09-30-a.md'), skill('superpowers:finishing-a-development-branch'),
      user('Next thing: add a status chip for MCP servers'), write('/r/src/chip.ts'));
    const l = deriveSessionLine(input(events, { ledgers: [ledger('Task 1: complete\nTask 2: complete\n', first)] }));
    expect(u(l, `rocket:${PLAN}`)).toMatchObject({ station: 'delivered', outcome: 'kept' });
    expect(u(l, 'task:idea:2').state).toBe('active');
  });

  it('Bash writes count: heredoc/redirect, sed -i, python open(w), git commit; /tmp and stdout redirects do not', () => {
    const idea = [running(), skill('superpowers:brainstorming', 'A')];
    const has = (cmd: string) => deriveSessionLine(input([...idea, bash(cmd)])).units.some((x) => x.id === 'task:idea:1');
    expect(has(heredocTest)).toBe(true);
    expect(has("sed -i '' 's/a/b/' src/x.ts")).toBe(true);
    expect(has("python3 - <<'EOF'\np='src/x.ts'; s=open(p).read(); open(p,'w').write(s)\nEOF")).toBe(true);
    expect(has('git add -A && git commit -q -m "feat: x"')).toBe(true);
    expect(has('pnpm test > /tmp/log 2>&1; cat x | head > /dev/null')).toBe(false);
    expect(has('grep -n "a > b" src/x.ts')).toBe(false);
    expect(has("cat <<'EOF'\nconst x = a > b;\nEOF")).toBe(false);
  });

  it('a spec written through a Bash heredoc is a spec unit (path resolved against the leading cd)', () => {
    const spec2 = '/r/af-x/docs/specs/2026-09-30-b.md';
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'B'),
      bash("cd /r/af-x && cat > docs/specs/2026-09-30-b.md <<'EOF'\n# B spec\nEOF")], { files: { [spec2]: '# B spec' } }));
    expect(u(l, `spec:${spec2}`)).toMatchObject({ kind: 'spec', title: 'B spec', parentId: 'idea:1' });
  });
});

describe('outcome fallback by branch (R4 relaxation)', () => {
  const P = '/r/af-foo/docs/plans/p.md';
  const build = (merge: string, opener: () => AppEvent | AppEvent[], tail: string[] = ['pnpm release:local']) => {
    const events = [running(), skill('superpowers:brainstorming', 'A'), write(P)];
    const first = seq + 1;
    events.push(bash('scripts/sdd-workspace docs/plans/p.md'), skill('superpowers:finishing-a-development-branch'),
      user('please also add the coordinator chip at the top'), ...[opener()].flat(), bash(merge), ...tail.map(bash));
    const L: LedgerInput = { dir: '/r/af-foo/.superpowers/sdd/p', planPath: P, md: '# SDD ledger\n\nTask 1: complete\nTask 2: complete\n', firstSeq: first, gone: false };
    return deriveSessionLine(input(events, { files: { [P]: '# P plan\n\n### Task 1: One\n\n### Task 2: Two\n' }, ledgers: [L] }));
  };
  const merge = (b: string) => `cd /r/agent-factory && git merge --no-ff ${b} -m "Merge foo"`;
  const openers = { write: () => write('/r/af-foo/src/x.ts'), spawn: () => spawn('e', 'Explore chip') };
  for (const [name, opener] of Object.entries(openers)) {
    it(`merge + release in an implicit idea credit the rocket by branch slug (${name})`, () => {
      const l = build(merge('feat/foo'), opener);
      expect(u(l, `rocket:${P}`)).toMatchObject({ station: 'delivered', outcome: 'released' });
    });
    it(`a different branch gives the rocket no outcome (${name})`, () => {
      const l = build(merge('feat/bar'), opener);
      expect(u(l, `rocket:${P}`)).toMatchObject({ station: 'delivered', outcome: 'kept' });
    });
  }
  it('merge target: the plan branch merged into an integration worktree does not ship the rocket; that branch\'s push ⇒ pr, its merge into main ⇒ merged', () => {
    const integ = 'cd /r/agent-factory && git worktree add ../af-batch -b feat/batch main && cd ../af-batch && git merge --no-ff feat/foo -m "batch"';
    expect(u(build(integ, openers.spawn, []), `rocket:${P}`)).toMatchObject({ outcome: 'kept' }); // as with no outcome command at all
    expect(u(build(integ, openers.spawn, ['git push -u origin feat/batch']), `rocket:${P}`)).toMatchObject({ station: 'delivered', outcome: 'pr' });
    expect(u(build(integ, openers.spawn, ['cd /r/agent-factory && git merge --no-ff feat/batch -m m']), `rocket:${P}`)).toMatchObject({ station: 'delivered', outcome: 'merged' });
    expect(u(build(integ, openers.spawn, ['cd /r/agent-factory && git merge --no-ff feat/batch -m m', 'pnpm release:local']), `rocket:${P}`)).toMatchObject({ station: 'delivered', outcome: 'released' });
  });
  it('bounded tasks edited inside the matched plan worktree ship with it; edits elsewhere do not', () => {
    const l = build(merge('feat/foo'), openers.write);
    expect(u(l, `rocket:${P}`)).toMatchObject({ station: 'delivered', outcome: 'released' });
    expect(u(l, 'rocket:idea:2')).toMatchObject({ station: 'delivered', outcome: 'released' });
    const merged = build(merge('feat/foo'), openers.write, []);
    expect(u(merged, 'rocket:idea:2')).toMatchObject({ outcome: 'merged' });
    const other = build(merge('feat/foo'), () => write('/r/other/src/y.ts'), []);
    expect(u(other, `rocket:${P}`).outcome).toBe('merged');
    expect(u(other, 'task:idea:2')).toMatchObject({ station: 'implement' });
  });
  it('a subagent code edit without a path is located by its own shell cwd', () => {
    const sub = (command: string) => tool('Bash', { command }, 'sub:a');
    const pySub = () => [sub('cd /r/af-foo && ls'), sub("python3 - <<'E'\np='src/x.ts'; open(p,'w').write('x')\nE")];
    const l = build(merge('feat/foo'), pySub);
    expect(u(l, 'rocket:idea:2')).toMatchObject({ station: 'delivered', outcome: 'released' });
    const onlyMerged = build(merge('feat/foo'), pySub, []);
    expect(u(onlyMerged, 'rocket:idea:2')).toMatchObject({ outcome: 'merged' });
    const never = build(merge('feat/foo'), () => sub("python3 - <<'E'\np='src/x.ts'; open(p,'w').write('x')\nE"), []);
    expect(u(never, 'task:idea:2')).toMatchObject({ station: 'implement' });
  });
  it('shell cwd is per agent: a subagent cd does not move main, and vice versa', () => {
    const spec = '/r/af-foo/docs/specs/s.md';
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'S'),
      tool('Bash', { command: 'cd /r/af-foo && ls' }, 'sub:a'), tool('Bash', { command: "cat > docs/specs/s.md <<'EOF'\n# S\nEOF" }, 'sub:a')]));
    expect(l.units.some((x) => x.id === `spec:${spec}`)).toBe(true);
    const m = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'S'),
      tool('Bash', { command: 'cd /r/af-foo && ls' }, 'sub:a'), bash("cat > docs/specs/s.md <<'EOF'\n# S\nEOF")]));
    expect(m.units.some((x) => x.id === 'spec:/r/docs/specs/s.md')).toBe(true);
  });
  it('review 1: a chained merge && release credits the rocket and worktree-bounded tasks', () => {
    const l = build('cd /r/agent-factory && git merge --no-ff feat/foo -m "Merge foo" && pnpm release:local', () => write('/r/af-foo/src/x.ts'), []);
    expect(u(l, `rocket:${P}`)).toMatchObject({ station: 'delivered', outcome: 'released' });
    expect(u(l, 'rocket:idea:2')).toMatchObject({ station: 'delivered', outcome: 'released' });
  });
  it('review 2: any release ships everything merged by branch since the previous release, once', () => {
    const Q = '/r/af-bee/docs/plans/q.md';
    const events = [running(), skill('superpowers:brainstorming', 'A'), write(P)];
    const fa = seq + 1;
    events.push(bash('scripts/sdd-workspace docs/plans/p.md'), skill('superpowers:finishing-a-development-branch'), user('please also add the coordinator chip'),
      spawn('e', 'Explore chip'), bash(merge('feat/foo')), user('now build the second thing'), skill('superpowers:brainstorming', 'B'), write(Q));
    const fb = seq + 1;
    events.push(bash('scripts/sdd-workspace docs/plans/q.md'), skill('superpowers:finishing-a-development-branch'));
    const led = (dir: string, plan: string, first: number): LedgerInput => ({ dir, planPath: plan, md: '# SDD ledger\n\nTask 1: complete\n', firstSeq: first, gone: false });
    const files = { [P]: '# P plan\n\n### Task 1: One\n', [Q]: '# Q plan\n\n### Task 1: Q\n' };
    const run = (more: string[]) => deriveSessionLine(input([...events, ...more.map(bash)], { files, ledgers: [led('/r/af-foo/.superpowers/sdd/p', P, fa), led('/r/af-bee/.superpowers/sdd/q', Q, fb)] }));
    const l = run(['pnpm release:local']);
    expect(u(l, `rocket:${P}`).outcome).toBe('released');
    expect(u(l, `rocket:${Q}`).outcome).toBe('released');
    const l2 = run(['pnpm release:local', 'pnpm release:local']);
    expect(u(l2, `rocket:${P}`).outcome).toBe('released');
    expect(u(l2, `rocket:${Q}`).outcome).toBe('released');
  });
  it('review 3: the slug matches the worktree directory only', () => {
    expect(u(build(merge('feat/docs'), openers.spawn, []), `rocket:${P}`).outcome).toBe('kept');
    expect(u(build(merge('feat/plans'), openers.spawn, []), `rocket:${P}`).outcome).toBe('kept');
  });
  it('review 4: branch token loses a trailing ), ~N or ^', () => {
    for (const m of ['(cd /r && git merge feat/foo)', 'git merge feat/foo~2', 'git merge feat/foo^']) expect(branchOf(m, 'merged')).toBe('feat/foo');
    expect(u(build('(cd /r && git merge feat/foo)', openers.spawn, []), `rocket:${P}`).outcome).toBe('merged');
  });
  it('merge only (no release) marks the rocket merged; gh pr create has no fallback', () => {
    expect(u(build(merge('feat/foo'), openers.spawn, []), `rocket:${P}`)).toMatchObject({ outcome: 'merged' });
    expect(u(build('gh pr create --fill', openers.spawn, []), `rocket:${P}`).outcome).toBe('kept');
    expect(u(build('git push -u origin feat/foo', openers.spawn, []), `rocket:${P}`)).toMatchObject({ outcome: 'pr' });
    expect(u(build('git push -u origin feat/foo', openers.spawn, []), `rocket:${P}`).prSeqs).toHaveLength(1);
    expect(u(build(merge('feat/foo'), openers.spawn, []), `rocket:${P}`).prSeqs).toBeUndefined();
  });
});

describe('line sources: todos, backlog', () => {
  const mcp = (name: string, inp: Record<string, unknown>) => tool(`mcp__pm-tool__${name}`, inp);

  it('MCP work-item calls (DONE / IN_REVIEW / PENDING) are ordinary tool calls: no unit, no station moves', () => {
    const calls = () => [mcp('update_work_item', { id: 'TASK-107', status: 'DONE' }), mcp('update_work_item', { id: 'TASK-103', status: 'IN_REVIEW' }),
      mcp('update_work_item', { id: 'TASK-101', status: 'PENDING' }), mcp('add_comment', { id: 'TASK-8', body: 'x' })];
    // Only MCP calls: the segment stays its plain idea — Discussion, not consumed.
    const only = deriveSessionLine(input([running(), user('flip the PM items'), ...calls()]));
    expect(brief(only)).toEqual(['idea:0@brainstorm:active']);
    expect(u(only, 'idea:0').title).toBe('Discussion');
    // Mixed into real work (a backlog naming the codes, a brainstorm, an edit, a release): the same line as without them.
    const P = '/r/.backlogs/x.md';
    const md = '## 🔥 Now\n- TASK-103 report export\n## 📥 Inbox\n- TASK-101 park me\n## ✅ Done\n- TASK-107 shipped → commit abc1234\n';
    const run = (withMcp: boolean) => {
      const ev0 = [running(), bash('cat .backlogs/x.md'), ...(withMcp ? calls() : []), skill('superpowers:brainstorming', 'A'),
        ...(withMcp ? calls() : []), write('/r/src/a.ts'), ...(withMcp ? calls() : []), bash('pnpm release:local'), idle()];
      return deriveSessionLine(input(ev0, { backlogs: [{ path: P, md, firstSeq: 2 }] })).units.map((x) => `${x.id}@${x.station}:${x.state}:${x.outcome ?? ''}`);
    };
    const without = run(false);
    expect(run(true)).toEqual(without);
    expect(without.some((x) => x.startsWith('task:wi:'))).toBe(false);
  });

  it('an idea with tracked tasks still ships a rocket on release', () => {
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'), tool('TodoWrite', { todos: [{ content: 'Do A', status: 'in_progress' }] }),
      write('/r/src/a.ts'), bash('pnpm release:local')]));
    expect(u(l, 'rocket:idea:1')).toMatchObject({ station: 'delivered', outcome: 'released' });
    expect(l.units.some((x) => x.id === 'task:idea:1')).toBe(false);
  });

  it('TodoWrite todos become tasks tagged #n', () => {
    const l = deriveSessionLine(input([running(), user('please fix the three bugs'),
      tool('TodoWrite', { todos: [{ content: 'Bug A', status: 'completed' }, { content: 'Bug B', status: 'in_progress' }, { content: 'Bug C', status: 'pending' }] })]));
    expect(brief(l).slice(1)).toEqual(['task:todo:0:0@assemble:done', 'task:todo:0:1@implement:active', 'task:todo:0:2@queued:waiting']);
    expect(u(l, 'task:todo:0:1')).toMatchObject({ tag: '#2', title: 'Bug B' });
  });

  it('backlog items: one root each; Inbox idea, Ready plan, Now task, Done rocket; state pass leaves them alone', () => {
    const P = '/r/af/.backlogs/ui.md';
    const md = '## 🔥 Now\n- Fix sidebar\n## 📋 Ready\n- Add chip\n## 📥 Inbox\n- New idea here\n## ✅ Done\n- ✅ Old → commit abc1234\n';
    const l = deriveSessionLine(input([running(), bash('cd /r/af && cat .backlogs/ui.md')], { backlogs: [{ path: P, md, firstSeq: 2 }] }));
    const bl = l.units.filter((x) => x.id.startsWith('bl:'));
    expect(bl.map((x) => `${x.kind}@${x.station}:${x.state}|${x.title}`)).toEqual([
      'task@implement:active|Fix sidebar', 'plan@planned:waiting|Add chip', 'idea@brainstorm:waiting|New idea here', 'rocket@delivered:done|Old',
    ]);
    expect(bl.every((x) => x.rootId === x.id && x.parentId === null)).toBe(true);
    expect(bl[3].outcome).toBe('done');
  });

  it('relative redirect after an earlier cd resolves via the tracked shell cwd', () => {
    const spec = '/r/af/docs/specs/b.md';
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'B'), bash('cd /r/af && ls'),
      bash("cat > docs/specs/b.md <<'EOF'\n# B\nEOF")], { files: { [spec]: '# B' } }));
    expect(l.units.some((x) => x.id === `spec:${spec}`)).toBe(true);
  });

  it('a relative cd resolves against the tracked shell cwd, not the session cwd', () => {
    const spec = '/r/af/docs/specs/b.md';
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'B'), bash('cd /r/af && ls'),
      bash("cd docs && cat > specs/b.md <<'EOF'\n# B\nEOF")], { files: { [spec]: '# B' } }));
    expect(l.units.some((x) => x.id === `spec:${spec}`)).toBe(true);
  });

  it('a subagent shell starts at the session cwd and does not use main\'s tracked cwd', () => {
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'S'), bash('cd /r/other && ls'),
      tool('Bash', { command: "cat > docs/specs/s.md <<'EOF'\n# S\nEOF" }, 'sub:a')]));
    expect(l.units.some((x) => x.id === 'spec:/r/docs/specs/s.md')).toBe(true);
    expect(l.units.some((x) => x.id === 'spec:/r/other/docs/specs/s.md')).toBe(false);
  });

  it('backlog items with matched ids: bl:<af-id>, shown at the most advanced copy, other copies listed', () => {
    const P = '/r/.backlogs/x.md';
    const md = '## 📥 Inbox\n- Same thing <!-- af:aaaaaa -->\n- Other idea\n## ✅ Done\n- Same thing → commit abc1234 <!-- af:aaaaaa -->\n';
    const items = parseBacklog(md);
    const matched = matchBacklogItems(items, [], (() => { let n = 0; return () => `new00${n++}`; })()).matched;
    const l = deriveSessionLine(input([running()], { backlogs: [{ path: P, md, firstSeq: 1, matched }] }));
    const bl = l.units.filter((x) => x.id.startsWith('bl:'));
    expect(bl.map((x) => `${x.id}|${x.kind}|${x.title}`)).toEqual(['bl:new000|idea|Other idea', 'bl:aaaaaa|rocket|Same thing']);
    expect(bl[1]).toMatchObject({ path: P, rootId: 'bl:aaaaaa', outcome: 'done', copies: [{ section: 'inbox', text: 'Same thing' }] });
    expect(bl[0].copies).toBeUndefined();
  });

  it('backlog items with the same key in two sections both show', () => {
    const P = '/r/.backlogs/x.md';
    const md = '## 📥 Inbox\n- Same thing\n## ✅ Done\n- Same thing → commit abc1234\n';
    const l = deriveSessionLine(input([running()], { backlogs: [{ path: P, md, firstSeq: 1 }] }));
    expect(l.units.filter((x) => x.id.startsWith('bl:')).map((x) => x.kind).sort()).toEqual(['idea', 'rocket']);
  });

  it('confirmed rockets leave the line; their plan and tasks stay consumed', () => {
    const P = '/r/.backlogs/x.md';
    const md = '## 📥 Inbox\n- Keep me\n## ✅ Done\n- Shipped → commit abc1234\n';
    const events = [running(), skill('superpowers:brainstorming', 'A'), write('/r/src/x.ts'), bash('git merge --no-ff feat/a')];
    const base = deriveSessionLine(input(events, { backlogs: [{ path: P, md, firstSeq: 1 }] }));
    expect(base.units.some((x) => x.id === 'rocket:idea:1')).toBe(true);
    const l = deriveSessionLine(input(events, { backlogs: [{ path: P, md, firstSeq: 1 }], confirmed: ['rocket:idea:1', `bl:${P}#shipped`, `bl:${P}#keep me`] }));
    expect(l.units.some((x) => x.id === 'rocket:idea:1' || x.id === `bl:${P}#shipped`)).toBe(false);
    expect(l.units.some((x) => x.id === `bl:${P}#keep me`)).toBe(true);   // only rockets are dropped
    expect(u(l, 'idea:1').state).toBe('done');
  });

  it('carryOver does not bring back a confirmed rocket', () => {
    const P = 'plan:/r/p.md';
    const prev: SessionLineDTO = { sessionId: 's1', mode: 'superpowers', workers: [], asks: [], recent: [], warning: null, updatedAt: '', units: [
      { id: P, kind: 'plan', title: 'P', parentId: 'idea:1', rootId: 'idea:1', station: 'planned', state: 'done', since: null, total: 1, doneCount: 1 },
      { id: 'rocket:/r/p.md', kind: 'rocket', title: 'P', parentId: P, rootId: 'idea:1', station: 'delivered', state: 'done', since: null, outcome: 'released' },
    ] };
    const next: SessionLineDTO = { ...prev, units: [prev.units[0]] };
    expect(carryOver(next, prev, ['rocket:/r/p.md']).units.map((x) => x.id)).toEqual([P]);
  });

  it('TaskCreate / TaskUpdate become task:task:<n> tagged #n; deleted removes the unit', () => {
    const l = deriveSessionLine(input([running(), user('do several things'),
      tool('TaskCreate', { subject: 'One' }), tool('TaskCreate', { subject: 'Two' }), tool('TaskCreate', { subject: 'Three' }),
      tool('TaskUpdate', { taskId: '1', status: 'completed' }), tool('TaskUpdate', { taskId: '2', status: 'in_progress' }), tool('TaskUpdate', { taskId: '3', status: 'deleted' })]));
    expect(brief(l).slice(1)).toEqual(['task:task:1@assemble:done', 'task:task:2@implement:active']);
    expect(u(l, 'task:task:2')).toMatchObject({ tag: '#2', title: 'Two' });
  });
});


describe('work units: one moving unit (spec work-units §3)', () => {
  const B = '/r/.backlogs/main.md';
  const ids = () => { let n = 0; return () => `new00${n++}`; };
  const blog = (md: string) => [{ path: B, md, firstSeq: 1, matched: matchBacklogItems(parseBacklog(md), [], ids()).matched }];
  const finished = (id: string) => ev({ t: 'agent.finished', sessionId: 's1', agentRef: `sub:${id}` } as AppEventBody);
  const FOO = '## 📥 Inbox\n- Search shows new items → `feat/foo` <!-- af:aaaaaa -->\n- Quick note from the nav bar <!-- af:bbbbbb -->\n';

  it('**Backlog:** in a spec links spec → plan → tasks → rocket to the item; the item and the idea are consumed', () => {
    const files = { [SPEC]: '# A spec\n\n**Backlog:** `af:aaaaaa`\n', [PLAN]: PLAN_MD };
    const events = [running(), skill('superpowers:brainstorming', 'Search shows new items'), write(SPEC), write(PLAN)];
    const first = seq + 1;
    events.push(bash('scripts/sdd-workspace docs/plans/2026-09-30-a.md'), bash('git merge --no-ff feat/a'));
    const l = deriveSessionLine(input(events, { files, ledgers: [ledger('Task 1: complete\nTask 2: complete\n', first)], backlogs: blog(FOO) }));
    expect(u(l, `spec:${SPEC}`)).toMatchObject({ parentId: 'bl:aaaaaa', rootId: 'bl:aaaaaa' });
    expect(u(l, `plan:${PLAN}`)).toMatchObject({ parentId: `spec:${SPEC}`, rootId: 'bl:aaaaaa' });
    expect(u(l, `task:${PLAN}#1`).rootId).toBe('bl:aaaaaa');
    expect(u(l, `rocket:${PLAN}`)).toMatchObject({ rootId: 'bl:aaaaaa', station: 'delivered', outcome: 'merged' });
    expect(u(l, 'bl:aaaaaa').state).toBe('done');
    expect(u(l, 'idea:1').state).toBe('done');
    expect(u(l, 'bl:bbbbbb')).toMatchObject({ station: 'brainstorm', state: 'waiting' });
  });

  it('reported line: a Now item is not consumed by inferred work the reports replace', () => {
    const md = '## 🔨 Now\n- Search shows new items <!-- af:aaaaaa -->\n';
    const evs = [running(), write('/r/src/x.ts')];
    expect(u(deriveSessionLine(input(evs, { backlogs: blog(md) })), 'bl:aaaaaa').state).toBe('done');   // inferred: consumed by main's edit
    const l = deriveSessionLine(input([...evs, rep('step', { step: 'build', title: 'R', new: true })], { backlogs: blog(md) }));
    expect(u(l, 'bl:aaaaaa')).toMatchObject({ kind: 'task', station: 'implement', state: 'active' });
    expect(brief(l)).toContain('task:W1:build@implement:active');
  });

  it('**Backlog:** in a plan without a spec makes the item the plan\'s parent', () => {
    const files = { [PLAN]: '# A plan\n\n**Backlog:** af:bbbbbb\n\n### Task 1: One\n' };
    const l = deriveSessionLine(input([running(), user('make the plan for quick note'), write(PLAN)], { files, backlogs: blog(FOO) }));
    expect(u(l, `plan:${PLAN}`)).toMatchObject({ parentId: 'bl:bbbbbb', rootId: 'bl:bbbbbb' });
    expect(u(l, 'bl:bbbbbb').state).toBe('done');
    expect(l.units.some((x) => x.id === 'idea:0' && x.state !== 'done')).toBe(false);
  });

  it('branch fallback: a plan in a worktree dir matching the item\'s branch slug, or created by worktree add / checkout -b', () => {
    const P1 = '/r/af-foo/docs/plans/p.md';
    const l = deriveSessionLine(input([running(), write(P1)], { files: { [P1]: '# P\n' }, backlogs: blog(FOO) }));
    expect(u(l, `plan:${P1}`)).toMatchObject({ parentId: 'bl:aaaaaa', rootId: 'bl:aaaaaa' });
    const md = '## 📥 Inbox\n- Quick note from the nav bar → `feat/quick-note` <!-- af:bbbbbb -->\n';
    const P2 = '/r/.wt/x1/docs/plans/q.md';
    const viaAdd = deriveSessionLine(input([running(), bash('git worktree add /r/.wt/x1 -b feat/quick-note origin/main'), write(P2)], { files: { [P2]: '# Q\n' }, backlogs: blog(md) }));
    expect(u(viaAdd, `plan:${P2}`).parentId).toBe('bl:bbbbbb');
    const viaCheckout = deriveSessionLine(input([running(), bash('cd /r/.wt/x1 && git checkout -b feat/quick-note origin/main'), write(P2)], { files: { [P2]: '# Q\n' }, backlogs: blog(md) }));
    expect(u(viaCheckout, `plan:${P2}`).parentId).toBe('bl:bbbbbb');
    const other = deriveSessionLine(input([running(), bash('git worktree add /r/.wt/x1 -b feat/other'), write(P2)], { files: { [P2]: '# Q\n' }, backlogs: blog(md) }));
    expect(u(other, `plan:${P2}`).parentId).toBe('idea:0');
  });

  it('a subagent like an item puts it at implement, active while it runs; its edits make no generic task', () => {
    const events = [running(), user('please run the items in parallel'), spawn('a', 'Search new items'), write('/r/src/a.ts', 'sub:a'), idle()];
    const l = deriveSessionLine(input(events, { backlogs: blog(FOO) }));
    expect(u(l, 'bl:aaaaaa')).toMatchObject({ kind: 'task', station: 'implement', state: 'active' });
    expect(u(l, 'bl:bbbbbb')).toMatchObject({ station: 'brainstorm', state: 'waiting' });
    expect(l.units.some((x) => x.id === 'task:idea:0')).toBe(false);
    expect(l.workers.find((w) => w.ref === 'sub:a')).toMatchObject({ unitId: 'bl:aaaaaa', station: 'implement' });
    const done = deriveSessionLine(input([...events, finished('a')], { backlogs: blog(FOO) }));
    // Once its subagent finished, the item it built waits at implement to ship (it no longer falls back to brainstorm).
    expect(u(done, 'bl:aaaaaa')).toMatchObject({ kind: 'task', station: 'implement', state: 'waiting' });
    expect(done.units.some((x) => x.id === 'task:idea:0')).toBe(false);
  });

  it('a finished subagent leaves a Ready item it built waiting at implement; a ticked item is delivered wherever it sits', () => {
    const md = '## 🔥 Now\n- [x] Search new items show up <!-- af:aaaaaa -->\n- [ ] Open folder tree <!-- af:bbbbbb -->\n## 📋 Ready\n- [ ] Export report as pdf <!-- af:cccccc -->\n';
    const events = [running(), user('go'), spawn('c', 'Export report pdf'), write('/r/src/c.ts', 'sub:c'), finished('c'), idle()];
    const l = deriveSessionLine(input(events, { backlogs: blog(md) }));
    expect(u(l, 'bl:aaaaaa')).toMatchObject({ kind: 'rocket', station: 'delivered', state: 'done', outcome: 'done' });
    expect(u(l, 'bl:bbbbbb')).toMatchObject({ station: 'implement' });
    expect(u(l, 'bl:cccccc')).toMatchObject({ kind: 'task', station: 'implement', state: 'waiting' });
  });

  it('a subagent equally like two items binds to neither', () => {
    const md = '## 📥 Inbox\n- Search panel layout <!-- af:aaaaaa -->\n- Search panel colors <!-- af:bbbbbb -->\n';
    const l = deriveSessionLine(input([running(), spawn('a', 'Search panel work')], { backlogs: blog(md) }));
    expect(l.units.filter((x) => x.id.startsWith('bl:')).map((x) => x.station)).toEqual(['brainstorm', 'brainstorm']);
    expect(l.workers.find((w) => w.ref === 'sub:a')!.unitId).toBe('task:sub:a'); // no item: the subagent's own task
  });

  it('Now items: active only through their bound subagent once any subagent is bound; an active Now item stops the generic task', () => {
    const md = '## 🔥 Now\n- Search shows new items <!-- af:aaaaaa -->\n- Quick note from the nav bar <!-- af:bbbbbb -->\n';
    const l = deriveSessionLine(input([running(), user('please run the items in parallel'), spawn('a', 'Quick note nav bar'), write('/r/.backlogs/notes.txt')], { backlogs: blog(md) }));
    expect(u(l, 'bl:bbbbbb').state).toBe('active');
    expect(u(l, 'bl:aaaaaa').state).toBe('waiting');
    expect(l.units.some((x) => x.id === 'task:idea:0')).toBe(false);
  });

  it('main edits inside a worktree linked to an item make no generic task', () => {
    const l = deriveSessionLine(input([running(), user('fix the search for new items'), write('/r/af-foo/src/a.ts')], { backlogs: blog(FOO) }));
    expect(l.units.some((x) => x.id === 'task:idea:0')).toBe(false);
  });

  it('a Done item whose linked plan has a rocket shows only the plan rocket', () => {
    const md = '## ✅ Done\n- Search shows new items → `feat/foo` → commit abc1234 <!-- af:aaaaaa -->\n';
    const P1 = '/r/af-foo/docs/plans/p.md';
    const events = [running(), write(P1)];
    const first = seq + 1;
    events.push(bash('scripts/sdd-workspace docs/plans/p.md'), bash('cd /r && git merge --no-ff feat/foo'));
    const L: LedgerInput = { dir: '/r/af-foo/.superpowers/sdd/p', planPath: P1, md: '# SDD ledger\n\nTask 1: complete\n', firstSeq: first, gone: false };
    const l = deriveSessionLine(input(events, { files: { [P1]: '# P plan\n\n### Task 1: One\n' }, ledgers: [L], backlogs: blog(md) }));
    // The dock shows delivered rockets without children (ui line-scene): exactly the plan rocket.
    const docked = l.units.filter((x) => x.kind === 'rocket' && x.station === 'delivered' && !l.units.some((c) => c.parentId === x.id));
    expect(docked.map((x) => `${x.id}|${x.rootId}|${x.outcome}`)).toEqual([`rocket:${P1}|bl:aaaaaa|merged`]);
    // Consumed: keeps its backlog kind (a Done item is a rocket), done, with children and no outcome of its own.
    expect(u(l, 'bl:aaaaaa')).toMatchObject({ kind: 'rocket', state: 'done', parentId: null });
    expect(u(l, 'bl:aaaaaa').outcome).toBeUndefined();
    expect(l.units.some((c) => c.parentId === 'bl:aaaaaa')).toBe(true);
  });

  it('ownership is decided when the work happens: subagents finished, a later user message ⇒ still no generic task or rocket', () => {
    const md = '## 🔥 Now\n- Search shows new items → `feat/foo` <!-- af:aaaaaa -->\n- Quick note from the nav bar → `feat/quick-note` <!-- af:bbbbbb -->\n';
    const WT = '/r/.claude/worktrees/agent-a1';
    const events = [running(), user('please run the items in parallel'), spawn('a', 'Search new items'), spawn('b', 'Quick note nav bar'),
      tool('Bash', { command: `cd ${WT} && git checkout -b feat/foo origin/main` }, 'sub:a'), write(`${WT}/src/a.ts`, 'sub:a'),
      finished('a'), finished('b'),
      bash(`cd "/r"; sed -i '' 's/^- \\[ \\] Search/- [x] Search/' .backlogs/main.md`),
      bash('git push -u origin feat/foo'),                                    // ships: the next real work opens a new idea
      user('now integrate the two branches for a test build please'),
      bash(`cd "${WT}" && git checkout -q -b tmp/integration && git merge --no-edit feat/quick-note`),
      bash("python3 - <<'EOF'\np='src/a.ts'\ns=open(p).read()\nopen(p,'w').write(s)\nEOF"),   // main fixes the merge inside the agent's worktree
      bash('git add -A && git commit -q --no-edit'),
      bash(`cd "/r" && python3 - <<'EOF'\np='.backlogs/main.md'\ns=open(p).read()\nopen(p,'w').write(s.replace('a','b'))\nEOF`),
      user('hold the quick note one for later'), bash(`cd /r && sed -i '' -E 's/(Quick note.*)/\\1 HOLD/' .backlogs/main.md`), idle()];
    const l = deriveSessionLine(input(events, { backlogs: blog(md) }));
    expect(l.units.filter((x) => /^(?:task|rocket):idea:/.test(x.id))).toEqual([]);
    // Built by sub:a, then `git push -u origin feat/foo` (its branch) ships it: a PR rocket under its own id.
    expect(u(l, 'bl:aaaaaa')).toMatchObject({ kind: 'rocket', station: 'delivered', state: 'done', outcome: 'pr' });
    expect(u(l, 'bl:bbbbbb')).toMatchObject({ kind: 'task', station: 'implement', state: 'waiting' });
  });

  it('main editing after a plain checkout of an item\'s branch works on that item', () => {
    const l = deriveSessionLine(input([running(), user('continue the quick note thing'), bash('cd "/r/wt two" && git checkout feat/foo'),
      bash("sed -i '' 's/a/b/' src/x.ts")], { backlogs: blog(FOO) }));
    expect(l.units.some((x) => x.id === 'task:idea:0')).toBe(false);
    // An unrelated edit elsewhere still gets the generic task.
    const other = deriveSessionLine(input([running(), user('continue the quick note thing'), bash('cd "/r/wt two" && git checkout feat/zzz'),
      bash("sed -i '' 's/a/b/' src/x.ts")], { backlogs: blog(FOO) }));
    expect(other.units.some((x) => x.id === 'task:idea:0')).toBe(true);
  });

  it('a slug-like ancestor above the repo does not swallow every edit', () => {
    const l = deriveSessionLine(input([running(), user('fix the search for new items'), write('/x/foo/repo/src/a.ts')], { cwd: '/x/foo/repo', backlogs: blog(FOO) }));
    expect(l.units.some((x) => x.id === 'task:idea:0')).toBe(true);
  });

  it('a bound subagent whose item is consumed sits at the item\'s child station', () => {
    const files = { [SPEC]: '# A spec\n\n**Backlog:** `af:aaaaaa`\n' };
    const l = deriveSessionLine(input([running(), spawn('a', 'Search new items'), write(SPEC, 'sub:a')], { files, backlogs: blog(FOO) }));
    expect(u(l, 'bl:aaaaaa').state).toBe('done');
    expect(l.workers.find((w) => w.ref === 'sub:a')).toMatchObject({ unitId: 'bl:aaaaaa', station: 'spec' });
  });

  it('branch fallback: git -C <dir> checkout -b and switch -c', () => {
    const md = '## 📥 Inbox\n- Quick note from the nav bar → `feat/quick-note` <!-- af:bbbbbb -->\n';
    const P2 = '/r/.wt/x1/docs/plans/q.md';
    for (const cmd of ['git -C /r/.wt/x1 checkout -b feat/quick-note origin/main', 'git -C "/r/.wt/x1" switch -c feat/quick-note', 'cd "/r/.wt/x1" && git switch -c feat/quick-note']) {
      const l = deriveSessionLine(input([running(), bash(cmd), write(P2)], { files: { [P2]: '# Q\n' }, backlogs: blog(md) }));
      expect(u(l, `plan:${P2}`).parentId).toBe('bl:bbbbbb');
    }
  });
});

describe('work units: main\'s own edits keep their task (fix round 2)', () => {
  const B = '/r/.backlogs/main.md';
  const ids = () => { let n = 0; return () => `new00${n++}`; };
  const blog = (md: string) => [{ path: B, md, firstSeq: 1, matched: matchBacklogItems(parseBacklog(md), [], ids()).matched }];
  const finished = (id: string) => ev({ t: 'agent.finished', sessionId: 's1', agentRef: `sub:${id}` } as AppEventBody);
  const NOW1 = '## 🔥 Now\n- Search shows new items <!-- af:aaaaaa -->\n';

  it('one Now item, nothing bound: an unrelated typo fix + merge ships a rocket under the Now item', () => {
    const l = deriveSessionLine(input([running(), user('fix the typo in the header please'), write('/r/src/header.ts'), bash('git commit -am typo && git merge --no-ff fix/typo'), idle()],
      { backlogs: blog(NOW1) }));
    const r = l.units.find((x) => x.kind === 'rocket')!;
    expect(r).toMatchObject({ parentId: 'bl:aaaaaa', rootId: 'bl:aaaaaa', station: 'delivered', outcome: 'merged' });
    expect(u(l, 'bl:aaaaaa').state).toBe('done');                       // consumed by its rocket
    expect(l.units.some((x) => x.kind === 'idea' && x.state !== 'done')).toBe(false);
  });

  it('one Now item, two shipped quick fixes: one rocket per segment, both under the item; no stray idea', () => {
    const l = deriveSessionLine(input([running(), user('fix the typo in the header please'), write('/r/src/header.ts'), bash('git merge --no-ff fix/typo'),
      user('and the footer link is broken too'), write('/r/src/footer.ts'), bash('git merge --no-ff fix/footer'), idle()], { backlogs: blog(NOW1) }));
    const rockets = l.units.filter((x) => x.kind === 'rocket');
    expect(rockets.map((x) => `${x.id}|${x.parentId}|${x.rootId}|${x.outcome}`))
      .toEqual(['rocket:idea:0|bl:aaaaaa|bl:aaaaaa|merged', 'rocket:idea:1|bl:aaaaaa|bl:aaaaaa|merged']);
    expect(l.units.filter((x) => x.kind === 'idea' && x.state !== 'done')).toEqual([]);
  });

  it('a pathless edit sits at the cwd of its own sub-command, not the final one', () => {
    const l = deriveSessionLine(input([running(), user('fix the typo in the header please'), bash("cd /r && sed -i '' 's/a/b/' src/a.ts; cd /tmp")]));
    expect(l.units.some((x) => x.id === 'task:idea:0')).toBe(true);
    expect(bashWrites("cd /r && sed -i '' 's/a/b/' src/a.ts; cd /tmp", '/x').codeAt).toBe('/r');
  });

  it('backlog titles drop markdown bold markers (ids unchanged)', () => {
    const md = '## 📋 Ready\n- **TASK-230 · HOLD** — cần __integrate__ <!-- af:aaaaaa -->\n';
    const l = deriveSessionLine(input([running()], { backlogs: blog(md) }));
    expect(u(l, 'bl:aaaaaa').title).toBe('TASK-230 · HOLD — cần integrate');
    const now = deriveSessionLine(input([running(), user('fix the typo in the header please'), write('/r/src/a.ts')], { backlogs: blog('## 🔥 Now\n- **Bold** item <!-- af:bbbbbb -->\n') }));
    expect(u(now, 'task:idea:0').title).toBe('Bold item');
  });

  it('two Now items, nothing bound: main\'s edit keeps the generic task', () => {
    const md = '## 🔥 Now\n- Search shows new items <!-- af:aaaaaa -->\n- Quick note from the nav bar <!-- af:bbbbbb -->\n';
    const l = deriveSessionLine(input([running(), user('fix the typo in the header please'), write('/r/src/header.ts')], { backlogs: blog(md) }));
    expect(u(l, 'task:idea:0')).toMatchObject({ parentId: 'idea:0', station: 'implement' });
  });

  it('a bound subagent in its own worktree does not swallow main\'s unrelated edit in the repo', () => {
    const events = [running(), user('please run the items in parallel'), spawn('a', 'Search new items'), write('/r/.claude/worktrees/agent-a1/src/a.ts', 'sub:a'),
      write('/r/src/other.ts')];
    const l = deriveSessionLine(input(events, { backlogs: blog(NOW1) }));
    expect(u(l, 'task:idea:0')).toMatchObject({ parentId: 'idea:0' });
    expect(u(l, 'bl:aaaaaa')).toMatchObject({ station: 'implement', state: 'active' });
  });

  it('main editing the repo while a bound subagent edits the same repo is the item\'s work; once it finished it is main\'s own', () => {
    const base = [running(), user('please run the items in parallel'), spawn('a', 'Search new items'), write('/r/src/a.ts', 'sub:a')];
    const during = deriveSessionLine(input([...base, write('/r/src/b.ts')], { backlogs: blog(NOW1) }));
    expect(during.units.some((x) => x.id === 'task:idea:0')).toBe(false);
    const after = deriveSessionLine(input([...base, finished('a'), write('/r/src/b.ts')], { backlogs: blog(NOW1) }));
    expect(after.units.some((x) => x.id === 'task:idea:0')).toBe(true);
  });

  it('a write into a worktree the same command creates for an item is the item\'s', () => {
    const md = '## 📥 Inbox\n- Search shows new items → `feat/foo` <!-- af:aaaaaa -->\n';
    const l = deriveSessionLine(input([running(), user('start the search fix please'), bash('git worktree add /r/wt/x -b feat/foo && echo x > /r/wt/x/src/a.ts')], { backlogs: blog(md) }));
    expect(l.units.some((x) => x.id === 'task:idea:0')).toBe(false);
  });

  it('a pathless edit outside the repo (memory files) is not code work', () => {
    const l = deriveSessionLine(input([running(), user('update the memory note please'), bash("cd /home/u/.claude/memory && sed -i '' 's/v6/v9/' MEMORY.md")]));
    expect(l.units.some((x) => x.id === 'task:idea:0')).toBe(false);
  });
});

describe('a question answered with housekeeping outside the repo is not Implement work', () => {
  const MEM = '/Users/u/.agent-factory/memory';
  it('python writes whose path comes from a shell variable / expanduser resolve to that file', () => {
    const byVar = bashWrites(`M=${MEM}; python3 - <<EOF\np='$M/MEMORY.md'; s=open(p).read()\nopen(p,'w').write(s)\nEOF`, '/r');
    expect(byVar.edits).toEqual([{ at: '/r', targets: [{ path: `${MEM}/MEMORY.md`, exact: true }] }]);
    const home = bashWrites("python3 - <<'EOF'\nimport json,os\np=os.path.expanduser('~/.claude/settings.json');d=json.load(open(p))\njson.dump(d,open(p,'w'))\nEOF", '/r');
    expect(home.edits[0].targets).toEqual([{ path: join(homedir(), '.claude/settings.json'), exact: true }]);
  });

  it('no bounded task: the turn only read things and updated a memory file outside the repo', () => {
    const l = deriveSessionLine(input([running(), user('Release thành công chưa nhỉ?'),
      bash('tail -25 ~/.agent-factory/release.log; cd /r/app && git log --oneline -1'),
      bash(`M=${MEM}; echo "released" >> $M/status.md; python3 - <<EOF\np='$M/MEMORY.md'; s=open(p).read()\nopen(p,'w').write(s)\nEOF`), idle()]));
    expect(l.units.filter((u) => u.kind === 'task')).toEqual([]);
  });

  it('the rtk wrapper is transparent: `rtk proxy git merge` ships like `git merge`', () => {
    expect(outcomeOf('cd /r && rtk proxy git merge --no-ff fix/a -m "m" 2>&1 | tail -1')).toBe('merged');
    expect(outcomeOf('rtk git merge fix/a')).toBe('merged');
    expect(branchOf('rtk proxy git merge --no-ff fix/a', 'merged')).toBe('fix/a');
    expect(bashWrites("rtk proxy sed -i '' 's/a/b/' src/a.ts", '/r').code).toBe(true);
    expect(outcomeOf('rtk gain')).toBeNull();
  });
});

describe('bashWrites: backlog housekeeping and quoted cd', () => {
  it('in-place writes that only name backlog files are not code edits', () => {
    expect(bashWrites(`cd "/r"; sed -i '' 's/a/b/' .backlogs/main.md; grep -n a .backlogs/main.md`, '/r').code).toBe(false);
    expect(bashWrites(`sed -i '' -E 's/(a)/\\1/; s/b/c/' /r/.backlogs/main.md`, '/r').code).toBe(false);
    expect(bashWrites("python3 - <<'EOF'\np='.backlogs/main.md'\ns=open(p).read()\nopen(p,'w').write(s)\nEOF", '/r').code).toBe(false);
    expect(bashWrites("python3 -c \"open('.backlogs/main.md','w').write('x')\"", '/r').code).toBe(false);
    expect(bashWrites('git add .backlogs/main.md && git commit -m "backlog: done"', '/r').code).toBe(false);
    // Code edits stay code edits.
    expect(bashWrites(`sed -i '' 's/a/b/' src/a.ts .backlogs/main.md`, '/r').code).toBe(true);
    expect(bashWrites(`sed -i '' 's/a/b/' $F`, '/r').code).toBe(true);
    expect(bashWrites("python3 - \"$f\" <<'EOF'\nimport sys\np=sys.argv[1]\nopen(p,'w').write('x')\nEOF", '/r').code).toBe(true);
    expect(bashWrites("python3 - <<'EOF'\nopen('src/a.py','w').write('x')\nEOF", '/r').code).toBe(true);
    expect(bashWrites('git add -A && git commit -m x', '/r').code).toBe(true);
    // A variable resolves to its nearest assignment before the open(); a scratch dir set in the command is not code.
    expect(bashWrites("python3 - <<'EOF'\np='src/a.py'\nopen(p,'w').write('x')\np='.backlogs/main.md'\nEOF", '/r').code).toBe(true);
    expect(bashWrites("python3 - <<'EOF'\np='.backlogs/main.md'\nopen(p,'w').write('x')\np='src/a.py'\nEOF", '/r').code).toBe(false);
    expect(bashWrites(`F=/tmp/pr-bodies; mkdir -p $F; sed -i '' "s/#PR_1/#5/g" $F/134.md`, '/r').code).toBe(false);
    // Nearest preceding assignment; paths are normalised before the backlog / scratch check.
    expect(bashWrites(`F=/tmp/x; sed -i '' 's/a/b/' $F/a.md; F=/r/src`, '/r').code).toBe(false);
    expect(bashWrites(`F=/r/src; sed -i '' 's/a/b/' $F/a.md; F=/tmp/x`, '/r').code).toBe(true);
    expect(bashWrites(`sed -i '' 's/a/b/' .backlogs/../src/a.ts`, '/r').code).toBe(true);
    expect(bashWrites(`sed -i '' 's/a/b/' /tmp/../r/src/a.ts`, '/r').code).toBe(true);
    expect(bashWrites("python3 -c \"open('.backlogs/../src/a.py','w').write('x')\"", '/r').code).toBe(true);
  });

  it('a leading cd with a quoted path (spaces) is followed', () => {
    expect(nextShellCwd('cd "/r/Acme Project" && ls', '/x')).toBe('/r/Acme Project');
    expect(nextShellCwd("cd '/r/a b'; ls", '/x')).toBe('/r/a b');
    expect(nextShellCwd('cd "sub dir"', '/r')).toBe('/r/sub dir');
    expect(nextShellCwd('cd "$HOME/x" && ls', '/r')).toBe('/r');
    expect(bashWrites('cd "/r/a b" && echo x > f.ts', '/r').paths).toEqual(['/r/a b/f.ts']);
    // Redirects resolve against the cwd of their own sub-command.
    expect(bashWrites('cd /r/a && echo x > f.ts; cd /r/b && echo y > g.ts', '/r').paths).toEqual(['/r/a/f.ts', '/r/b/g.ts']);
    expect(bashWrites('ls; cd sub && echo x > f.ts', '/r').paths).toEqual(['/r/sub/f.ts']);
  });
});

describe('work units: items that left the file (gone) keep their work', () => {
  const B = '/r/.backlogs/main.md';
  const finished = (id: string) => ev({ t: 'agent.finished', sessionId: 's1', agentRef: `sub:${id}` } as AppEventBody);
  const blog = (md: string, gone?: { id: string; text: string }[]) =>
    [{ path: B, md, firstSeq: 1, matched: matchBacklogItems(parseBacklog(md), [], () => 'zzzzzz').matched, ...(gone ? { gone } : {}) }];
  const generic = (l: SessionLineDTO) => l.units.filter((x) => /^(?:task|rocket):idea:/.test(x.id) || x.title === 'Discussion').map((x) => x.id);
  const COMBINED = '## 📥 Inbox\n- Export report as pdf <!-- af:cccccc -->\n\n## ✅ Done\n- TASK-107 · TASK-132 · TASK-133 → PR #61 merged into release (commit dd49d71), deployed <!-- af:dddddd -->\n';
  const GONE = [
    { id: 'aaaaaa', text: '**TASK-107 · new item missing from search** — bounded. Repro first, then fix the sort → `fix/task-107-search`. Est 16h.' },
    { id: 'bbbbbb', text: '**TASK-132 · move target must be a folder** — bounded. Add the is_folder check + test.' },
  ];
  /** Two subagents work, finish, main merges; a later user message and a later main edit in one agent's worktree. */
  const session = () => [running(), user('please run the queued items in parallel'), spawn('a', 'TASK-107 search new item'), spawn('b', 'TASK-132 move target folder'),
    write('/r/.claude/worktrees/agent-a/src/a.ts', 'sub:a'), write('/r/src/b.ts', 'sub:b'), finished('a'), finished('b'),
    bash('git merge --no-ff fix/task-107-search'), user('go with option one please'), write('/r/.claude/worktrees/agent-a/src/a2.ts'),
    bash('git push -u origin feat/batch'), idle()];

  it('absent `gone`: the subagents bind to nothing once their lines are merged into one Done line (today)', () => {
    const l = deriveSessionLine(input(session(), { backlogs: blog(COMBINED) }));
    expect(generic(l).length).toBeGreaterThan(0);
  });

  it('absorber by leading code: work of items merged into a combined Done line is that rocket\'s, no generic task/rocket/idea', () => {
    const l = deriveSessionLine(input(session(), { backlogs: blog(COMBINED, GONE) }));
    expect(generic(l)).toEqual([]);
    expect(brief(l)).toEqual(['bl:cccccc@brainstorm:waiting', 'bl:dddddd@delivered:done']);
    expect(u(l, 'bl:dddddd')).toMatchObject({ kind: 'rocket', outcome: 'done' });
    expect(l.units.some((x) => x.id.includes('aaaaaa') || x.id.includes('bbbbbb'))).toBe(false); // a gone item is never a unit
    // While it runs, the subagent stands at the absorber.
    const live = deriveSessionLine(input(session().slice(0, 5), { backlogs: blog(COMBINED, GONE) }));
    expect(live.workers.find((w) => w.ref === 'sub:a')).toMatchObject({ unitId: 'bl:dddddd' });
  });

  it('a gone item\'s branch token links a worktree; its **Backlog:** ref hangs a spec off the absorber', () => {
    const S = '/r/docs/specs/2026-10-01-s.md';
    const events = [running(), user('fix the search for new items please'), bash('git worktree add /r/wt/s -b fix/task-107-search'), write('/r/wt/s/src/a.ts'), write(S), idle()];
    const l = deriveSessionLine(input(events, { files: { [S]: '# S spec\n\n**Backlog:** af:aaaaaa\n' }, backlogs: blog(COMBINED, GONE) }));
    expect(generic(l)).toEqual([]);
    expect(u(l, `spec:${S}`)).toMatchObject({ parentId: 'bl:dddddd', rootId: 'bl:dddddd' });
  });

  it('a description whose leading code only the combined line still names binds to that line (its own row was reused)', () => {
    const events = [running(), user('please run the queued items in parallel'), spawn('c', 'TASK-133 doc html + attachments'), write('/r/src/c.ts', 'sub:c'), finished('c'), idle()];
    const l = deriveSessionLine(input(events, { backlogs: blog(COMBINED, GONE) }));
    expect(generic(l)).toEqual([]);
    expect(brief(l)).toEqual(['bl:cccccc@brainstorm:waiting', 'bl:dddddd@delivered:done']);
  });

  it('absorber by similarity: the surviving item most like the gone text; an unfinished absorber is held at implement by the subagent', () => {
    const md = '## 📋 Ready\n- [ ] Search misses new entries → waiting for review <!-- af:dddddd -->\n- [ ] Export report as pdf <!-- af:cccccc -->\n';
    const gone = [{ id: 'aaaaaa', text: 'Item list search misses new entries — repro first' }];
    const events = [running(), user('please run the queued items in parallel'), spawn('a', 'Item list repro'), write('/r/src/a.ts', 'sub:a')];
    const l = deriveSessionLine(input(events, { backlogs: blog(md, gone) }));
    expect(generic(l)).toEqual([]);
    expect(u(l, 'bl:dddddd')).toMatchObject({ kind: 'task', station: 'implement', state: 'active' });
    expect(u(l, 'bl:cccccc')).toMatchObject({ station: 'planned' });
    const done = deriveSessionLine(input([...events, finished('a'), bash('git push -u origin feat/x'), user('and now something else entirely'), idle()], { backlogs: blog(md, gone) }));
    expect(generic(done)).toEqual([]);
    expect(u(done, 'bl:dddddd')).toMatchObject({ kind: 'task', station: 'implement', state: 'waiting' }); // built; feat/x is not its branch
  });

  it('gone without an absorber: the work is still owned (no generic task/rocket) and draws nothing', () => {
    const md = '## 📥 Inbox\n- Export report as pdf <!-- af:cccccc -->\n';
    const l = deriveSessionLine(input(session(), { backlogs: blog(md, GONE) }));
    expect(generic(l)).toEqual([]);
    expect(brief(l)).toEqual(['bl:cccccc@brainstorm:waiting']);
    const live = deriveSessionLine(input(session().slice(0, 5), { backlogs: blog(md, GONE) }));
    expect(live.workers.find((w) => w.ref === 'sub:a')!.unitId).toBeUndefined();
    expect(generic(live)).toEqual([]);
  });

  it('an implicit idea whose segment only saw the gone item\'s work is consumed (no stray idea at brainstorm)', () => {
    const events = [running(), user('please run the queued items in parallel'), bash('git push -u origin feat/earlier'), user('now look around and run the search item'),
      spawn('x', 'Explore the code base', 'Explore'), spawn('a', 'TASK-107 search new item'), write('/r/src/a.ts', 'sub:a'), finished('a'), finished('x'), idle()];
    const l = deriveSessionLine(input(events, { backlogs: blog(COMBINED, GONE) }));
    expect(l.units.filter((x) => x.state !== 'done').map((x) => x.id)).toEqual(['bl:cccccc']);
    expect(generic(l)).toEqual([]);
  });

  it('junk in `gone` never throws; a gone row that is back in the file is ignored', () => {
    const l = deriveSessionLine(input(session(), { backlogs: blog(COMBINED, [null, { id: 1 }, { id: 'dddddd', text: 'TASK-999 other' }, ...GONE] as never) }));
    expect(l.warning).toBeNull();
    expect(generic(l)).toEqual([]);
  });
});

describe('writes outside the repo are not code edits (real commands)', () => {
  const real = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'lines', 'outside-writes.json'), 'utf8')) as
    Record<'A' | 'B', { cwd: string; shell: string; command: string }>;
  const lineOf = (x: { cwd: string; shell: string; command: string }, extra: AppEvent[] = []) =>
    deriveSessionLine(input([running(), user('first thing to build please'), write(`${x.cwd}/src/a.ts`), bash('git merge --no-ff fix/a'),
      user('đã deploy xong, kiểm tra kết quả'), bash(`cd "${x.shell}"`), bash(x.command), ...extra, idle()], { cwd: x.cwd }));
  const generic = (l: SessionLineDTO) => l.units.filter((y) => /(?:^|:)idea:1$/.test(y.id)).map((y) => y.id); // the idea a code edit would open, and its task/rocket

  it('A: one python heredoc rewriting the backlog and memory files through `q=M+f; open(q,"w")` opens nothing', () => {
    const w = bashWrites(real.A.command, real.A.cwd, real.A.shell);
    expect(w.edits).toHaveLength(1);
    expect(w.edits[0].at).toBe(real.A.cwd);
    expect(w.edits[0].targets).toEqual([
      { path: `${real.A.cwd}/.backlogs/main.md`, exact: true },
      { path: '/Users/me/.agent-factory/accounts/acc-1/projects/-Users-me-Projects-Tools-Project-Tracker/memory', exact: false },
    ]);
    expect(generic(lineOf(real.A))).toEqual([]);
  });

  it('B: `cd <memory dir> 2>/dev/null && sed -i … && python3 open(p,"w")` edits where the cd went, outside the repo', () => {
    const mem = '/Users/me/.agent-factory/accounts/acc-1/projects/-Users-me-Projects-Playground/memory';
    const w = bashWrites(real.B.command, real.B.cwd, real.B.shell);
    expect(w.edits.map((e) => e.at)).toEqual([mem, mem]);
    expect(w.edits.flatMap((e) => e.targets ?? [])).toEqual([{ path: `${mem}/MEMORY.md`, exact: true }, { path: `${mem}/agent-factory-work-units-status.md`, exact: true }]);
    expect(generic(lineOf(real.B))).toEqual([]);
    // The shell stays in the memory dir: a later pathless edit there is not code either; one back inside the repo is.
    expect(generic(lineOf(real.B, [bash("sed -i '' 's/a/b/' MEMORY.md")]))).toEqual([]);
    expect(generic(lineOf(real.B, [bash(`cd ${real.B.cwd}/agent-factory-x && sed -i '' 's/a/b/' src/a.ts`)])).length).toBe(2);
  });

  it('python targets through a variable prefix', () => {
    const py = (body: string) => bashWrites(`python3 - <<'EOF'\n${body}\nEOF`, '/r').edits;
    const targets = (body: string) => py(body)[0]?.targets;
    expect(targets("M='/home/u/mem/'\nfor f in ['a.md','b.md']:\n    open(M+f,'w').write('x')")).toEqual([{ path: '/home/u/mem', exact: false }]);
    expect(targets("M='/home/u/mem'\nopen(f\"{M}/{name}\", 'w').write('x')")).toEqual([{ path: '/home/u/mem', exact: false }]);
    expect(targets("M='/home/u/mem'\nopen(f'{M}/a.md', 'w').write('x')")).toEqual([{ path: '/home/u/mem/a.md', exact: true }]);
    expect(targets("import os\nM='/home/u/mem'\nopen(os.path.join(M, f), 'w').write('x')")).toEqual([{ path: '/home/u/mem', exact: false }]);
    expect(targets("import os\nM='/home/u/mem'\nopen(os.path.join(M, 'a.md'), 'w').write('x')")).toEqual([{ path: '/home/u/mem/a.md', exact: true }]);
    expect(targets("M='/home/u/mem/'\nq=M+'a.md'\nopen(q,'w').write('x')")).toEqual([{ path: '/home/u/mem/a.md', exact: true }]);
    expect(targets("M='src/'\nopen(M+f,'w').write('x')")).toEqual([{ path: '/r/src', exact: false }]);
    // The nearest preceding assignment wins; no literal assignment (argv, a loop variable) ⇒ unknown target.
    expect(targets("M='/r/src/'\nM='/home/u/mem/'\nopen(M+f,'w').write('x')")).toEqual([{ path: '/home/u/mem', exact: false }]);
    expect(targets("import sys\nM=sys.argv[1]\nopen(M+f,'w').write('x')")).toBeNull();
    expect(targets("for q in names:\n    open(q,'w').write('x')")).toBeNull();
    expect(targets("M='/home/u/mem/'\nopen(M+f,'w').write('x')\nopen(g,'w').write('y')")).toBeNull();
    // Only backlog / scratch prefixes: housekeeping, no edit at all.
    expect(py("B='.backlogs/'\nfor f in fs:\n    open(B+f,'w').write('x')")).toEqual([]);
    expect(py("T='/tmp/out/'\nopen(T+f,'w').write('x')")).toEqual([]);
  });

  it('derive: a resolved target decides, an unknown one falls back to where the command ran', () => {
    const has = (cmd: string, cwd = CWD) => deriveSessionLine(input([running(), user('update the memory note please'), bash(cmd)], { cwd })).units.some((x) => x.id === 'task:idea:0');
    expect(has("python3 - <<'EOF'\nM='/home/u/mem/'\nfor f in fs:\n    open(M+f,'w').write('x')\nEOF")).toBe(false);
    expect(has("python3 - <<'EOF'\nM='/r/src/'\nfor f in fs:\n    open(M+f,'w').write('x')\nEOF")).toBe(true);
    expect(has("python3 - <<'EOF'\nM='/r/.backlogs/'\nopen(M+f,'w').write('x')\nopen('/home/u/mem/a.md','w').write('y')\nEOF")).toBe(false);
    expect(has("python3 - <<'EOF'\nimport sys\nopen(sys.argv[1]+f,'w').write('x')\nEOF")).toBe(true);     // unresolvable stays code
    // sys.argv[n] is the script's n-th argument (shell vars of the command substituted).
    expect(has("M=/home/u/mem; python3 - \"$M\" <<'EOF'\nimport sys\nM=sys.argv[1]; p=M+'/a.md'; s=open(p).read()\nopen(p,'w').write(s)\nEOF")).toBe(false);
    expect(has("python3 - '/r/src' <<'EOF'\nimport sys\nM=sys.argv[1]\nopen(M+'/a.ts','w').write('x')\nEOF")).toBe(true);
    expect(has("python3 - <<'EOF'\nM='/home/'\nopen(M+f,'w').write('x')\nEOF", '/home/u/repo')).toBe(true); // a prefix above the repo may reach it
    expect(has("cd /tmp && sed -i '' 's/a/b/' /r/src/a.ts")).toBe(true);                                    // the operand, not the cwd
    expect(has("cd /home/u/mem 2>/dev/null && sed -i '' 's/a/b/' MEMORY.md")).toBe(false);
    expect(has("cd /home/u/mem >/dev/null 2>&1 && sed -i '' 's/a/b/' MEMORY.md")).toBe(false);
    expect(has("cd /r/agent-factory-x 2>/dev/null && sed -i '' 's/a/b/' src/a.ts")).toBe(true);            // a subdir of the repo stays code
    expect(has("sed -i '' 's/a/b/' /home/u/mem/MEMORY.md && sed -i '' 's/a/b/' src/a.ts")).toBe(true);     // a later edit in the repo counts
  });
});

describe('MCP work items are not line evidence (removed 2026-10-01: the line reads no PM tool)', () => {
  const B = '/r/.backlogs/main.md';
  const mcp = (id: string, status: string) => tool('mcp__pm-tool__update_work_item', { id, status });
  const blog = (md: string) => [{ path: B, md, firstSeq: 1, matched: matchBacklogItems(parseBacklog(md), [], () => 'zzzzzz').matched }];
  const MD = '## 📥 Inbox\n- **TASK-138/139/140 · Resource planning — allocation** — architectural <!-- af:cccccc -->\n'
    + '\n## ✅ Done\n- TASK-107 · TASK-132 → PR #61 merged into release (commit dd49d71), deployed <!-- af:dddddd -->\n';

  it('a code a backlog item names does not join it: the item keeps its own station, nothing hangs under it', () => {
    const l = deriveSessionLine(input([running(), user('flip the items'), mcp('TASK-107', 'DONE'), mcp('TASK-139', 'IN_REVIEW'), idle()], { backlogs: blog(MD) }));
    expect(u(l, 'bl:dddddd')).toMatchObject({ kind: 'rocket', station: 'delivered', state: 'done', outcome: 'done' });
    expect(u(l, 'bl:cccccc')).toMatchObject({ kind: 'idea', station: 'brainstorm', state: 'waiting' });
    expect(l.units.some((x) => x.parentId === 'bl:dddddd' || x.parentId === 'bl:cccccc')).toBe(false);
  });

  it('every work item flipped to DONE does not deliver the idea: no rocket:idea:<k>', () => {
    const l = deriveSessionLine(input([running(), user('flip these to done'), mcp('TASK-383', 'DONE'), mcp('TASK-387', 'DONE'), idle()]));
    expect(brief(l)).toEqual(['idea:0@brainstorm:waiting']);
    const l1 = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'Sprint close'), mcp('TASK-5', 'DONE'), idle()]));
    expect(l1.units.filter((x) => x.kind === 'rocket')).toEqual([]);
  });

  it('merge path unchanged: the segment\'s merge outcome ships its rocket', () => {
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'), mcp('TASK-1', 'DONE'), write('/r/src/a.ts'), bash('git merge --no-ff feat/a'), idle()]));
    expect(l.units.filter((x) => x.kind === 'rocket').map((x) => `${x.id}:${x.outcome}`)).toEqual(['rocket:idea:1:merged']);
    expect(l.units.some((x) => x.id.startsWith('task:wi:'))).toBe(false);
  });
});

describe('dispatching subagents splits the idea into tasks at implement', () => {
  const finished = (id: string) => ev({ t: 'agent.finished', sessionId: 's1', agentRef: `sub:${id}` } as AppEventBody);
  const two = () => [running(), skill('superpowers:brainstorming', 'Split the parser'), spawn('a', 'Refactor parser'), spawn('b', 'Add CLI flag'),
    write('/r/src/parser.ts', 'sub:a'), write('/r/src/cli.ts', 'sub:b')];
  const subs = (l: SessionLineDTO) => l.units.filter((x) => x.id.startsWith('task:sub:'));

  it('two spawns from one idea: the idea is consumed, two tasks at implement, active while they run; workers bound', () => {
    const l = deriveSessionLine(input(two()));
    expect(u(l, 'idea:1').state).toBe('done');
    expect(subs(l).map((x) => `${x.id}|${x.tag}|${x.title}|${x.station}:${x.state}|${x.parentId}|${x.rootId}`)).toEqual([
      'task:sub:a|S1|Refactor parser|implement:active|idea:1|idea:1', 'task:sub:b|S2|Add CLI flag|implement:active|idea:1|idea:1']);
    expect(l.units.some((x) => x.id === 'task:idea:1')).toBe(false);
    expect(l.workers.filter((w) => w.ref !== 'main').map((w) => `${w.ref}>${w.unitId}@${w.station}`)).toEqual(['sub:a>task:sub:a@implement', 'sub:b>task:sub:b@implement']);
  });

  it('a finished subagent waits at implement until the segment ships; main editing in its tree while it runs is its work', () => {
    const l = deriveSessionLine(input([...two(), write('/r/src/parser2.ts'), finished('a'), idle()]));
    expect(u(l, 'task:sub:a')).toMatchObject({ station: 'implement', state: 'waiting' });
    expect(l.units.some((x) => x.id === 'task:idea:1' || x.kind === 'rocket')).toBe(false);
  });

  it('merge ships the segment: one rocket:idea:<k>, the tasks go to assemble done', () => {
    const l = deriveSessionLine(input([...two(), finished('a'), finished('b'), bash('git merge --no-ff feat/parser'), idle()]));
    expect(l.units.filter((x) => x.kind === 'rocket').map((x) => `${x.id}:${x.outcome}:${x.parentId}`)).toEqual(['rocket:idea:1:merged:idea:1']);
    expect(subs(l).map((x) => `${x.station}:${x.state}`)).toEqual(['assemble:done', 'assemble:done']);
  });

  it('main\'s own unrelated edit keeps its generic task; still one rocket per segment', () => {
    const ev0 = [...two(), finished('a'), finished('b'), write('/r/src/main-only.ts')];
    const open = deriveSessionLine(input([...ev0, idle()]));
    expect(u(open, 'task:idea:1')).toMatchObject({ station: 'implement' });
    const shipped = deriveSessionLine(input([...ev0, bash('git merge --no-ff feat/parser'), idle()]));
    expect(shipped.units.filter((x) => x.kind === 'rocket').map((x) => x.id)).toEqual(['rocket:idea:1']);
    expect(subs(shipped).every((x) => x.station === 'assemble' && x.state === 'done')).toBe(true);
  });

  it('re-dispatch via SendMessage keeps the same unit', () => {
    const l = deriveSessionLine(input([...two(), finished('a'), tool('SendMessage', { to: 'a1b2c3', message: 'one more thing' }),
      write('/r/src/parser3.ts', 'sub:a'), idle()]));
    expect(subs(l).map((x) => x.id)).toEqual(['task:sub:a', 'task:sub:b']);
    expect(l.units.some((x) => x.id === 'task:idea:1')).toBe(false);
  });

  it('a subagent resumed by SendMessage (re-spawned, same ref) keeps its one unit: active while it runs again, waiting after, no new idea', () => {
    const resumed = [...two(), finished('a'), skill('superpowers:finishing-a-development-branch'),
      user('please address the review notes on the parser'), tool('SendMessage', { to: 'ae387b0d126561564', message: 'fix the notes' }),
      spawn('a', 'Refactor parser'), write('/r/src/parser3.ts', 'sub:a')];
    const l = deriveSessionLine(input(resumed));
    expect(subs(l).map((x) => `${x.id}|${x.tag}|${x.station}:${x.state}|${x.parentId}`)).toEqual([
      'task:sub:a|S1|implement:active|idea:1', 'task:sub:b|S2|implement:active|idea:1']);
    expect(l.units.filter((x) => x.kind === 'idea').map((x) => x.id)).toEqual(['idea:1']);
    expect(l.workers.find((w) => w.ref === 'sub:a')).toMatchObject({ unitId: 'task:sub:a', station: 'implement' });
    const after = deriveSessionLine(input([...resumed, finished('a'), idle()]));
    expect(u(after, 'task:sub:a')).toMatchObject({ tag: 'S1', station: 'implement', state: 'waiting' });
    expect(after.units.filter((x) => x.kind === 'idea').map((x) => x.id)).toEqual(['idea:1']);
  });

  it('research-only subagents are brainstorm work: the idea stays at brainstorm', () => {
    for (const kind of ['Explore', 'Plan', 'claude-code-guide', 'statusline-setup']) {
      const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'Look around'), spawn(`x${kind}`, 'Survey the code', kind)]));
      expect(subs(l)).toEqual([]);
      expect(u(l, 'idea:1')).toMatchObject({ station: 'brainstorm', state: 'active' });
    }
  });

  it('chat segment (no idea yet): the tasks hang off idea:0', () => {
    const l = deriveSessionLine(input([running(), user('please fix both bugs in parallel'), spawn('a', 'Fix bug A'), spawn('b', 'Fix bug B')]));
    expect(subs(l).map((x) => `${x.parentId}|${x.tag}`)).toEqual(['idea:0|S1', 'idea:0|S2']);
    expect(u(l, 'idea:0').state).toBe('done');
  });

  it('a backlog-bound spawn and SDD build subagents make no sub task', () => {
    const md = '## 🔥 Now\n- Search shows new items <!-- af:aaaaaa -->\n';
    const backlogs = [{ path: '/r/.backlogs/main.md', md, firstSeq: 1, matched: matchBacklogItems(parseBacklog(md), [], () => 'zzzzzz').matched }];
    const bound = deriveSessionLine(input([running(), user('run the search item'), spawn('a', 'Search shows new items'), write('/r/src/a.ts', 'sub:a')], { backlogs }));
    expect(subs(bound)).toEqual([]);
    expect(bound.workers.find((w) => w.ref === 'sub:a')!.unitId).toBe('bl:aaaaaa');
    const sdd = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'), spawn('i', 'Implement Task 1: one'), spawn('r', 'Final review')]));
    expect(subs(sdd)).toEqual([]);
  });
});

describe('a backlog item its subagent built waits to ship instead of falling back', () => {
  const B = '/r/.backlogs/main.md';
  const ids = () => { let n = 0; return () => `new00${n++}`; };
  const blog = (md: string) => [{ path: B, md, firstSeq: 1, matched: matchBacklogItems(parseBacklog(md), [], ids()).matched }];
  const finished = (id: string) => ev({ t: 'agent.finished', sessionId: 's1', agentRef: `sub:${id}` } as AppEventBody);
  const sub = (id: string, command: string) => tool('Bash', { command }, `sub:${id}`);
  const WT = '/r/.claude/worktrees/agent-c1';
  const MD = '## 📋 Ready\n- [ ] Export report as pdf <!-- af:cccccc -->\n- [ ] Dark mode toggle in settings <!-- af:dddddd -->\n## 📥 Inbox\n- Quick note from the nav bar <!-- af:bbbbbb -->\n';
  const built = () => [running(), user('please run the ready items'), spawn('c', 'Export report pdf'),
    sub('c', `cd "${WT}" && git checkout -b feat/export-pdf origin/main`), write(`${WT}/src/c.ts`, 'sub:c'),
    sub('c', `git -C "${WT}" add src && git -C "${WT}" commit -q -m "feat: export pdf"`), finished('c')];
  const bl = (l: SessionLineDTO, id: string) => { const x = u(l, id); return `${x.kind}@${x.station}:${x.state}${x.outcome ? `:${x.outcome}` : ''}`; };

  it('subagent edits + finishes, nothing shipped ⇒ the Ready item stays at implement, waiting (Inbox too)', () => {
    const l = deriveSessionLine(input([...built(), idle()], { backlogs: blog(MD) }));
    expect(bl(l, 'bl:cccccc')).toBe('task@implement:waiting');
    expect(bl(l, 'bl:dddddd')).toBe('plan@planned:waiting');
    expect(l.units.filter((x) => /^(?:task|rocket):idea:/.test(x.id))).toEqual([]);
    const inbox = deriveSessionLine(input([running(), spawn('b', 'Quick note nav bar'), write('/r/src/note.ts', 'sub:b'), finished('b'), idle()], { backlogs: blog(MD) }));
    expect(bl(inbox, 'bl:bbbbbb')).toBe('task@implement:waiting');
  });

  it('main merging the item\'s branch ⇒ rocket merged (same id); then release:local ⇒ released', () => {
    const merged = deriveSessionLine(input([...built(), bash('git merge --no-ff feat/export-pdf'), idle()], { backlogs: blog(MD) }));
    expect(u(merged, 'bl:cccccc')).toMatchObject({ kind: 'rocket', station: 'delivered', state: 'done', outcome: 'merged', rootId: 'bl:cccccc' });
    expect(bl(merged, 'bl:dddddd')).toBe('plan@planned:waiting');
    const released = deriveSessionLine(input([...built(), bash('git merge --no-ff feat/export-pdf'), bash('pnpm release:local'), idle()], { backlogs: blog(MD) }));
    expect(bl(released, 'bl:cccccc')).toBe('rocket@delivered:done:released');
    // A release with nothing merged since does not ship a built item.
    const notMerged = deriveSessionLine(input([...built(), bash('pnpm release:local'), idle()], { backlogs: blog(MD) }));
    expect(bl(notMerged, 'bl:cccccc')).toBe('task@implement:waiting');
  });

  it('other credits: a merge loop over branches, a push -u / PR from the item\'s worktree, the bound subagent\'s own push', () => {
    const loop = deriveSessionLine(input([...built(), bash('for b in feat/x feat/export-pdf; do git merge -q --no-ff --no-edit $b 2>&1 | grep -i conflict; done'), idle()], { backlogs: blog(MD) }));
    expect(bl(loop, 'bl:cccccc')).toBe('rocket@delivered:done:merged');
    const pr = deriveSessionLine(input([...built(), bash(`cd "${WT}" && gh pr create --fill`), idle()], { backlogs: blog(MD) }));
    expect(bl(pr, 'bl:cccccc')).toBe('rocket@delivered:done:pr');
    expect(pr.units.find((x) => x.id === 'bl:cccccc')!.prSeqs).toHaveLength(1);
    const own = [running(), spawn('c', 'Export report pdf'), write(`${WT}/src/c.ts`, 'sub:c'), sub('c', `cd "${WT}" && git push -u origin HEAD`), finished('c'), idle()];
    expect(bl(deriveSessionLine(input(own, { backlogs: blog(MD) })), 'bl:cccccc')).toBe('rocket@delivered:done:pr');
    // An unrelated branch merged by main does not ship the item.
    const other = deriveSessionLine(input([...built(), bash('git merge --no-ff feat/other'), idle()], { backlogs: blog(MD) }));
    expect(bl(other, 'bl:cccccc')).toBe('task@implement:waiting');
  });

  it('a subagent that only read falls back to the section\'s station; no text rule: an item whose line says ⏸ / HOLD ships like any other', () => {
    const reads = [running(), spawn('c', 'Export report pdf'), tool('Read', { file_path: '/r/src/c.ts' }, 'sub:c'), sub('c', 'cd /r && grep -rn pdf src | head'),
      write('/tmp/notes.md', 'sub:c'), write('/r/.backlogs/main.md', 'sub:c'), finished('c'), idle()];
    expect(bl(deriveSessionLine(input(reads, { backlogs: blog(MD) })), 'bl:cccccc')).toBe('plan@planned:waiting');
    const hold = '## 📋 Ready\n- [ ] ⏸ **Export report as pdf · HOLD** — waiting on the vendor <!-- af:cccccc -->\n';
    const work = () => [running(), spawn('c', 'Export report pdf'), sub('c', `cd "${WT}" && git checkout -b feat/export-pdf origin/main`), write(`${WT}/src/c.ts`, 'sub:c'), finished('c')];
    expect(bl(deriveSessionLine(input([...work(), idle()], { backlogs: blog(hold) })), 'bl:cccccc')).toBe('task@implement:waiting');
    expect(bl(deriveSessionLine(input([...work(), bash('git merge --no-ff feat/export-pdf'), idle()], { backlogs: blog(hold) })), 'bl:cccccc')).toBe('rocket@delivered:done:merged');
  });

  describe('merge target: a merge ships only into the main line', () => {
    const BATCH = '/r/.claude/worktrees/batch';
    const ADD = 'git worktree add -q -b feat/batch .claude/worktrees/batch origin/main';
    const LOOP = `cd ${BATCH} && for b in feat/x feat/export-pdf; do git merge -q --no-ff --no-edit $b 2>&1 | grep -i conflict; done`;
    const line = (...cmds: string[]) => deriveSessionLine(input([...built(), ...cmds.map(bash), idle()], { backlogs: blog(MD) }));

    it('merged into a batch branch in a `git worktree add`-ed dir: contained there, not shipped', () => {
      const l = line(ADD, LOOP);
      expect(bl(l, 'bl:cccccc')).toBe('task@implement:waiting');
      expect(l.units.filter((x) => x.kind === 'rocket')).toEqual([]);
    });
    it('the batch branch pushed with -u ⇒ every contained item ships as pr (prSeqs: the push)', () => {
      const l = line(ADD, LOOP, `cd ${BATCH} && git push -q -u origin feat/batch 2>&1 | tail -1`);
      expect(bl(l, 'bl:cccccc')).toBe('rocket@delivered:done:pr');
      expect(u(l, 'bl:cccccc').prSeqs).toHaveLength(1);
      expect(bl(l, 'bl:dddddd')).toBe('plan@planned:waiting');
    });
    it('`gh pr create` for the batch branch (--head, or run in its worktree) ⇒ pr', () => {
      expect(bl(line(ADD, LOOP, 'cd /r && gh pr create --base main --head feat/batch --title t --body b'), 'bl:cccccc')).toBe('rocket@delivered:done:pr');
      expect(bl(line(ADD, LOOP, `cd ${BATCH} && gh pr create --fill`), 'bl:cccccc')).toBe('rocket@delivered:done:pr');
      expect(bl(line(ADD, LOOP, 'cd /r && gh pr create --base main --head feat/unrelated --title t --body b'), 'bl:cccccc')).toBe('task@implement:waiting');
    });
    it('the batch branch merged into the main line ⇒ merged; release:local after that ⇒ released', () => {
      expect(bl(line(ADD, LOOP, 'cd /r && git merge --no-ff feat/batch'), 'bl:cccccc')).toBe('rocket@delivered:done:merged');
      expect(bl(line(ADD, LOOP, `cd ${BATCH} && git push -u origin feat/batch`, 'cd /r && git merge --no-ff feat/batch'), 'bl:cccccc')).toBe('rocket@delivered:done:merged');
      expect(bl(line(ADD, LOOP, 'cd /r && git merge --no-ff feat/batch', 'pnpm release:local'), 'bl:cccccc')).toBe('rocket@delivered:done:released');
      expect(bl(line(ADD, LOOP, 'pnpm release:local'), 'bl:cccccc')).toBe('task@implement:waiting'); // nothing reached the main line
    });
    it('a temp branch in an isolation worktree (TASK-230: `git checkout -q -b tmp/integration && git merge <item branch>`) ships nothing, ever', () => {
      const TMP = 'cd /r/.claude/worktrees/agent-other && git checkout -q -b tmp/integration && git merge -q --no-edit feat/x feat/export-pdf 2>&1|tail -2; git diff --name-only --diff-filter=U';
      expect(bl(line(TMP), 'bl:cccccc')).toBe('task@implement:waiting');
      // A new branch made there later holds none of it: its push ships only what was merged into it.
      const again = 'git checkout -q -b feat/batch origin/main && git merge -q --no-edit feat/x';
      expect(bl(line(TMP, again, 'git push -q -u origin feat/batch'), 'bl:cccccc')).toBe('task@implement:waiting');
      expect(bl(line(TMP, 'git checkout -q -b feat/batch origin/main && git merge -q --no-edit feat/export-pdf', 'git push -q -u origin feat/batch'), 'bl:cccccc')).toBe('rocket@delivered:done:pr');
    });
    it('a merge that does not ship is no outcome: it neither closes the idea nor credits the segment\'s own work', () => {
      const l = deriveSessionLine(input([running(), user('fix the typo in the header please'), write('/r/src/h.ts'), bash(ADD), bash(`cd ${BATCH} && git merge --no-ff feat/x`),
        user('and now the footer typo as well'), write('/r/src/f.ts'), idle()]));
      expect(brief(l)).toEqual(['idea:0@brainstorm:done', 'task:idea:0@implement:waiting']);
      const shipped = deriveSessionLine(input([running(), user('fix the typo in the header please'), write('/r/src/h.ts'), bash('git merge --no-ff feat/x'), idle()]));
      expect(brief(shipped)).toEqual(['idea:0@brainstorm:done', 'rocket:idea:0@delivered:done']);
    });
    it('a known base branch receives as the main line wherever it is checked out (main / master / develop / release/*)', () => {
      for (const base of ['main', 'master', 'develop', 'release/staging']) {
        expect(bl(line(`git worktree add -q ../r-base ${base}`, 'cd ../r-base && git merge --no-ff feat/export-pdf'), 'bl:cccccc')).toBe('rocket@delivered:done:merged');
      }
      expect(bl(line(`git worktree add -q -b feat/batch ../r-batch main`, 'cd ../r-batch && git checkout main && git merge --no-ff feat/export-pdf'), 'bl:cccccc')).toBe('rocket@delivered:done:merged');
      expect(bl(line(`git worktree add -q ../r-other feat/other`, 'git -C ../r-other merge --no-ff feat/export-pdf'), 'bl:cccccc')).toBe('task@implement:waiting');
      expect(bl(line('git -C "$W" merge --no-ff feat/export-pdf'), 'bl:cccccc')).toBe('task@implement:waiting'); // where it lands is unknown
    });
  });

  it('a multi-code description binds every item it names by code; its edits and its branch count for all of them', () => {
    const md = '## 📋 Ready\n- [ ] **TASK-357 · Stage in detail panel** — with 366 + 367 <!-- af:aaa357 -->\n- [ ] **TASK-366 · One state axis** <!-- af:aaa366 -->\n'
      + '- [ ] **TASK-367 · Dead code StageTab** <!-- af:aaa367 -->\n- [ ] **TASK-353 · Release list tab** <!-- af:aaa353 -->\n- [ ] **TASK-382 · Move many sprint tasks** <!-- af:aaa382 -->\n';
    const W2 = '/r/.claude/worktrees/agent-s1';
    const start = [running(), spawn('s', 'Stage cluster TASK-357/366/367'), spawn('p', 'Planning TASK-353 + TASK-382')];
    const live = deriveSessionLine(input(start, { backlogs: blog(md) }));
    expect(['bl:aaa357', 'bl:aaa366', 'bl:aaa367', 'bl:aaa353', 'bl:aaa382'].map((id) => bl(live, id))).toEqual(Array(5).fill('task@implement:active'));
    const done = [...start, sub('s', `cd "${W2}" && git checkout -b feat/task-stage-axis origin/main`), write(`${W2}/src/a.ts`, 'sub:s'), finished('s'),
      tool('Read', { file_path: '/r/src/b.ts' }, 'sub:p'), finished('p')];
    const after = deriveSessionLine(input([...done, idle()], { backlogs: blog(md) }));
    expect(['bl:aaa357', 'bl:aaa366', 'bl:aaa367', 'bl:aaa353', 'bl:aaa382'].map((id) => bl(after, id)))
      .toEqual([...Array(3).fill('task@implement:waiting'), 'plan@planned:waiting', 'plan@planned:waiting']);
    const merged = deriveSessionLine(input([...done, bash('git merge --no-ff feat/task-stage-axis'), idle()], { backlogs: blog(md) }));
    expect(['bl:aaa357', 'bl:aaa366', 'bl:aaa367'].map((id) => bl(merged, id))).toEqual(Array(3).fill('rocket@delivered:done:merged'));
    // A code two items name: today's single-best rule (here: no binding).
    const twice = '## 📋 Ready\n- [ ] **TASK-1 · Alpha** <!-- af:aaaaa1 -->\n- [ ] **TASK-2 · Beta** see TASK-1 <!-- af:aaaaa2 -->\n- [ ] **TASK-3 · Gamma** <!-- af:aaaaa3 -->\n';
    const amb = deriveSessionLine(input([running(), spawn('x', 'Cluster TASK-1 + TASK-3')], { backlogs: blog(twice) }));
    expect(['bl:aaaaa1', 'bl:aaaaa2', 'bl:aaaaa3'].map((id) => bl(amb, id))).toEqual(Array(3).fill('plan@planned:waiting'));
  });
});

describe('prSeqs (spec ci-status §2)', () => {
  it('a bounded rocket shipped by push -u && gh pr create keeps that command seq', () => {
    const events = [running(), skill('superpowers:brainstorming', 'Git branch'), user('duyệt'), write('/r/agent-factory-x/src/branch.ts')];
    const pr = bash('git push -u origin feat/x && gh pr create --fill');
    const l = deriveSessionLine(input([...events, pr]));
    expect(u(l, 'rocket:idea:1')).toMatchObject({ outcome: 'pr', prSeqs: [pr.seq] });
  });
  it('two pr commands on the same rocket: both seqs, in order; merge/release add none', () => {
    const events = [running(), skill('superpowers:brainstorming', 'Git branch'), user('duyệt'), write('/r/agent-factory-x/src/branch.ts')];
    const push = bash('git push -u origin feat/x');
    const create = bash('gh pr create --fill --head feat/x');
    const l = deriveSessionLine(input([...events, push, create, bash('pnpm release:local')]));
    expect(u(l, 'rocket:idea:1').prSeqs).toEqual([push.seq, create.seq]);
    const plain = deriveSessionLine(input([...events, bash('pnpm release:local')]));
    expect(u(plain, 'rocket:idea:1').prSeqs).toBeUndefined();
  });
});

describe('editing an existing spec/plan is a doc touch, not a new spec (real session f344504d)', () => {
  const S2 = '/r/docs/specs/2026-09-30-old.md';
  const P2 = '/r/docs/plans/2026-09-30-old.md';
  const kinds = (l: SessionLineDTO) => l.units.filter((x) => x.kind === 'spec' || x.kind === 'plan').map((x) => x.id);
  it('Edit / MultiEdit of a spec or plan by main makes no spec/plan unit and no generic task', () => {
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'Tweak docs'), tool('Edit', { file_path: S2, old_string: 'a', new_string: 'b' }),
      tool('MultiEdit', { file_path: P2, edits: [] }), idle()]));
    expect(kinds(l)).toEqual([]);
    expect(l.units.some((x) => x.id === 'task:idea:1')).toBe(false);
  });
  it('a Write authors the spec (new or rewritten); a later Edit of it changes nothing', () => {
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'), write(SPEC), tool('Edit', { file_path: SPEC }), idle()]));
    expect(kinds(l)).toEqual([`spec:${SPEC}`]);
  });
  it('Bash: `cat > spec <<EOF` authors it; `cat >> plan`, sed -i and python open(…,"w") of an existing doc are touches (no unit, no task)', () => {
    const authored = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'), bash(`cat > ${SPEC} <<'EOF'\n# A spec\nEOF`), idle()]));
    expect(kinds(authored)).toEqual([`spec:${SPEC}`]);
    const touched = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'),
      bash(`cat >> docs/plans/2026-09-30-old.md <<'EOF'\n### Task 4: more\nEOF`),
      bash(`sed -i '' 's/a/b/' ${S2}`),
      bash(`python3 - <<'EOF'\np='docs/specs/2026-09-30-old.md'\ns=open(p).read()\nopen(p,'w').write(s)\nEOF`), idle()]));
    expect(kinds(touched)).toEqual([]);
    expect(touched.units.some((x) => x.id === 'task:idea:1')).toBe(false);
  });
  it('a dispatched implementer editing a spec in its worktree adds no spec to its segment', () => {
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'Fix it'), spawn('x', 'Done MCP items reach delivered'),
      tool('Edit', { file_path: '/r-wt/docs/specs/2026-09-30-a.md' }, 'sub:x'),
      tool('Bash', { command: `cd /r-wt && python3 - <<'EOF'\np='docs/specs/2026-09-30-a.md'\ns=open(p).read()\nopen(p,'w').write(s)\nEOF` }, 'sub:x'), idle()]));
    expect(kinds(l)).toEqual([]);
    expect(l.units.map((x) => x.id)).toEqual(['idea:1', 'task:sub:x']);
  });
});

describe('sub tasks ship when their worktree branch merges (real session f344504d, fix/wi-delivered)', () => {
  const P = '/p';
  const finished = (id: string) => ev({ t: 'agent.finished', sessionId: 's1', agentRef: `sub:${id}` } as AppEventBody);
  const sb = (command: string, id = 'x') => tool('Bash', { command }, `sub:${id}` as AgentRef);
  const pin = (events: AppEvent[]) => input(events, { cwd: P, files: {} });
  const subs = (l: SessionLineDTO) => l.units.filter((x) => x.id.startsWith('task:sub:')).map((x) => `${x.id}@${x.station}:${x.state}`);
  const rockets = (l: SessionLineDTO) => l.units.filter((x) => x.kind === 'rocket').map((x) => `${x.id}:${x.outcome}`);
  const MERGE = 'cd /p/agent-factory && git status --short | head -3; git log --oneline -2; git merge --no-ff -q fix/wi-delivered -m "Merge branch \'fix/wi-delivered\' — x\n\nCo-Authored-By: C <n@a.com>" && git log --oneline -1 && pnpm -r test 2>&1 | head; pnpm -r typecheck 2>&1 | tail -2';
  const segment = (add = 'cd /p/agent-factory && git worktree add ../agent-factory-wi-delivered -b fix/wi-delivered main 2>&1 | tail -1 && cd ../agent-factory-wi-delivered && pnpm install --offline 2>&1 | tail -1') => [
    running(), user('Trong cây việc lại kẹt 4 item đã giao mà chưa thấy về delivered'), skill('superpowers:brainstorming', 'Kẹt 4 item'),
    bash(add), spawn('x', 'Done MCP items reach delivered'),
    sb(`cd /p/agent-factory-wi-delivered/packages/daemon && python3 - <<'EOF'\np='src/workflow/derive-line.ts'\ns=open(p).read()\nopen(p,'w').write(s)\nEOF`),
    tool('Edit', { file_path: '/p/agent-factory-wi-delivered/packages/daemon/test/workflow/derive-line.test.ts' }, 'sub:x'),
    tool('Edit', { file_path: '/p/agent-factory-wi-delivered/docs/specs/2026-09-30-agent-factory-session-line-sources.md' }, 'sub:x'),
    sb(`cd /p/agent-factory-wi-delivered && git add -A && git commit -q -m "feat(line): x"`), finished('x'),
  ];
  const later = [user('Cái trao đổi thì đổi thành Discussion đi'), skill('superpowers:brainstorming', 'Discussion'), bash('cd /p/agent-factory && git worktree add ../agent-factory-discussion -b fix/discussion-title main'),
    bash(`cd /p/agent-factory-discussion && sed -i '' 's/a/b/' packages/ui/src/x.ts`)];

  it('merge in the segment: rocket:idea:<k> merged, the sub task assembled, no spec', () => {
    const l = deriveSessionLine(pin([...segment(), bash(MERGE), idle()]));
    expect(rockets(l)).toEqual(['rocket:idea:1:merged']);
    expect(subs(l)).toEqual(['task:sub:x@assemble:done']);
    expect(l.units.some((x) => x.kind === 'spec')).toBe(false);
  });
  it('a release in a later segment upgrades it to released', () => {
    const l = deriveSessionLine(pin([...segment(), bash(MERGE), ...later, bash('cd /p/agent-factory && git merge --no-ff -q fix/discussion-title -m m'),
      bash('git status --short | head -3; git log --oneline -1; pnpm release:local 2>&1 | tail -8'), idle()]));
    expect(rockets(l).sort()).toEqual(['rocket:idea:1:released', 'rocket:idea:2:released']);
    expect(subs(l)).toEqual(['task:sub:x@assemble:done']);
  });
  it('merged from a later segment: the sub task still ships (worktree branch, -b)', () => {
    const l = deriveSessionLine(pin([...segment(), ...later, bash(MERGE), idle()]));
    expect(rockets(l)).toEqual(['rocket:idea:1:merged']);
    expect(subs(l)).toEqual(['task:sub:x@assemble:done']);
    expect(u(l, 'task:idea:2')).toMatchObject({ station: 'implement' }); // the later segment's own work is not shipped by it
  });
  it('a worktree the session never saw created ships by slug of its dir name', () => {
    const l = deriveSessionLine(pin([...segment('true'), ...later, bash(MERGE), idle()]));
    expect(rockets(l)).toEqual(['rocket:idea:1:merged']);
    expect(subs(l)).toEqual(['task:sub:x@assemble:done']);
  });
  it('a worktree on another branch (checked out there) is not shipped by a slug-alike branch', () => {
    const l = deriveSessionLine(pin([...segment('cd /p/agent-factory && git worktree add ../agent-factory-wi-delivered -b fix/other main'), ...later,
      bash(MERGE), idle()]));
    expect(rockets(l)).toEqual(['rocket:idea:2:merged']); // the merge ships its own segment, as before
    expect(subs(l)).toEqual(['task:sub:x@implement:waiting']);
  });
  describe('merge target', () => {
    const BATCH = 'cd /p/agent-factory && git worktree add ../agent-factory-batch -b feat/batch main && cd ../agent-factory-batch && git merge --no-ff -q fix/wi-delivered -m "batch"';
    it('merged into an integration branch in another worktree: the sub task waits, no rocket', () => {
      const l = deriveSessionLine(pin([...segment(), bash(BATCH), idle()]));
      expect(rockets(l)).toEqual([]);
      expect(subs(l)).toEqual(['task:sub:x@implement:waiting']);
    });
    it('the integration branch pushed with -u ⇒ rocket:idea:<k> pr; merged into main in the primary checkout (a child of the cwd) ⇒ merged; released', () => {
      const pr = deriveSessionLine(pin([...segment(), bash(BATCH), bash('git push -u origin feat/batch'), idle()]));
      expect(rockets(pr)).toEqual(['rocket:idea:1:pr']);
      expect(u(pr, 'rocket:idea:1').prSeqs).toHaveLength(1);
      expect(subs(pr)).toEqual(['task:sub:x@assemble:done']);
      const merged = deriveSessionLine(pin([...segment(), bash(BATCH), ...later, bash('cd /p/agent-factory && git merge --no-ff -q feat/batch -m m'), idle()]));
      expect(rockets(merged)).toEqual(['rocket:idea:1:merged']);
      const released = deriveSessionLine(pin([...segment(), bash(BATCH), bash('cd /p/agent-factory && git merge --no-ff -q feat/batch -m m && pnpm release:local'), idle()]));
      expect(rockets(released)).toEqual(['rocket:idea:1:released']);
    });
  });
  it('a sub that edited the main checkout directly ships with its segment only', () => {
    const own = [running(), user('fix the thing directly in main please'), skill('superpowers:brainstorming', 'Direct'), spawn('y', 'Edit main checkout'),
      tool('Edit', { file_path: '/p/agent-factory/packages/daemon/src/a.ts' }, 'sub:y'), finished('y')];
    const other = deriveSessionLine(pin([...own, ...later, bash('cd /p/agent-factory && git merge --no-ff fix/discussion-title'), idle()]));
    expect(subs(other)).toEqual(['task:sub:y@implement:waiting']);
    const same = deriveSessionLine(pin([...own, bash('cd /p/agent-factory && git push -u origin main'), idle()]));
    expect(rockets(same)).toEqual(['rocket:idea:1:pr']);
    expect(subs(same)).toEqual(['task:sub:y@assemble:done']);
  });
});

describe('awaiting: the session handed control back for your approval (✋)', () => {
  const say = (text: string, agentRef: AgentRef = 'main') => ev({ t: 'message.assistant', sessionId: 's1', agentRef, text });
  const turn = () => ev({ t: 'turn.finished', sessionId: 's1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: null, durationMs: 1, isError: false });
  const ASK = 'Thiết kế gồm 3 phần:\n\n- upload\n- preview\n\nBạn thấy thiết kế này ổn chưa? Nếu đồng ý, mình sẽ viết spec vào `docs/x.md` để bạn review, sau đó mới lên plan.';
  const brainstorm = () => [running(), user('Đính kèm file trong comment'), skill('superpowers:brainstorming')];
  const question = (id: string, status: 'pending' | 'answered') => ({ id, kind: 'question' as const, projectId: 'p', sliceId: null, sessionId: 's1', agentRef: 'main' as AgentRef,
    payload: {} as never, status, answer: null, createdAt: '', answeredAt: null });

  it('Mark Done (session.reviewed) clears it; a question asked after that waits again', () => {
    const reviewed = () => ev({ t: 'session.reviewed', sessionId: 's1' });
    const asked = [...brainstorm(), say(ASK), turn(), idle()];
    expect(deriveSessionLine(input(asked)).awaiting).toBeTruthy();
    expect(deriveSessionLine(input([...asked, reviewed(), idle()])).awaiting ?? null).toBeNull();
    const again = deriveSessionLine(input([...asked, reviewed(), running(), say('Bạn có muốn mình commit luôn không?'), turn(), idle()]));
    expect(again.awaiting?.text).toBe('Bạn có muốn mình commit luôn không?');
  });

  it('real shape: brainstorm, main idle after a turn whose last message asks to approve the design', () => {
    const head = brainstorm(), say1 = say(ASK);
    const l = deriveSessionLine(input([...head, say1, turn(), idle()]));
    expect(l.awaiting).toEqual({ station: 'brainstorm', unitId: 'idea:1', since: say1.at, text: 'Bạn thấy thiết kế này ổn chưa?' });
    expect(l.workers[0]).toMatchObject({ ref: 'main', description: 'Waiting for your approval', active: false });
  });

  it('a trailing question or an English cue counts; the text is that sentence, short', () => {
    expect(deriveSessionLine(input([...brainstorm(), say('Done exploring.\n\nShould I go with approach B?'), turn(), idle()])).awaiting?.text)
      .toBe('Should I go with approach B?');
    expect(deriveSessionLine(input([...brainstorm(), say('Here is the design. Let me know if it looks fine and I will proceed.'), turn(), idle()])).awaiting?.text)
      .toBe('Let me know if it looks fine and I will proceed.');
    const long = deriveSessionLine(input([...brainstorm(), say(`${'Rất dài '.repeat(20)}ổn chưa?`), turn(), idle()])).awaiting!.text;
    expect(long.length).toBeLessThanOrEqual(80);
    expect(long.endsWith('…')).toBe(true);
  });

  it('spec / plan / final waiting for a go are awaiting there', () => {
    const spec = deriveSessionLine(input([...brainstorm(), write(SPEC), say('Spec đã viết. Bạn duyệt giúp nhé.'), turn(), idle()]));
    expect(spec.awaiting).toMatchObject({ station: 'spec', unitId: `spec:${SPEC}` });
    const plan = deriveSessionLine(input([...brainstorm(), write(SPEC), write(PLAN), say('Plan xong. Bắt đầu build được không?'), turn(), idle()]));
    expect(plan.awaiting).toMatchObject({ station: 'planned', unitId: `plan:${PLAN}` });
  });

  it('not while a real question is pending (❓ stays), main runs, or a subagent runs', () => {
    const asked = deriveSessionLine(input([...brainstorm(), say(ASK), ev({ t: 'interaction.raised', interaction: question('q1', 'pending') })]));
    expect(asked.asks).toEqual([{ station: 'brainstorm', count: 1 }]);
    expect(asked.awaiting ?? null).toBeNull();
    expect(deriveSessionLine(input([...brainstorm(), say(ASK)])).awaiting ?? null).toBeNull();           // main still running
    expect(deriveSessionLine(input([...brainstorm(), spawn('x', 'Explore code', 'Explore'), say(ASK), turn(), idle()])).awaiting ?? null).toBeNull();
  });

  it('not when the last message neither asks nor seeks approval', () => {
    expect(deriveSessionLine(input([...brainstorm(), say('Mình đã đọc xong code. Phần comment nằm ở `comments.ts`.'), turn(), idle()])).awaiting ?? null).toBeNull();
    expect(deriveSessionLine(input([running(), user('sửa cái nút giúp mình nhé'), bash('sed -i "s/a/b/" /r/src/a.ts'), say('Xong rồi.'), turn(), idle()])).awaiting ?? null).toBeNull();
    expect(deriveSessionLine(input([running(), user('hello there, a question'), say('Đã chạy release xong.'), turn(), idle()])).awaiting ?? null).toBeNull();
  });

  it('a cue without "?" counts only when it addresses you; "chờ bạn chọn" / "let me know" / "your call" do', () => {
    const chat = (text: string) => deriveSessionLine(input([running(), user('hello there, a question'), say(text), turn(), idle()])).awaiting ?? null;
    expect(chat('Đã cập nhật PMT. Mình vẫn để 3 task ở IN_REVIEW cho tới khi PO xác nhận.')).toBeNull();          // real c53820b8
    expect(chat('TASK-108 và TASK-109 cũng chưa có trong file, vẫn chờ bạn chọn hướng xử lý như mình đề xuất ở trên.')?.text)  // real dc1ee6ed
      .toMatch(/^TASK-108 và TASK-109 .*…$/);
    expect(chat('Hai hướng đều được. Đợi bạn quyết.')?.text).toBe('Đợi bạn quyết.');
    expect(chat('Both work. Your call.')?.text).toBe('Your call.');
    expect(chat('Anh duyệt giúp em bản này nhé.')?.text).toBe('Anh duyệt giúp em bản này nhé.');
    expect(chat('Deployed. Waiting for QA to confirm.')).toBeNull();
    expect(chat('Deployed. Please confirm it works for you.')?.text).toBe('Please confirm it works for you.');
  });

  it('any stage counts: a build that ends asking waits at its unit', () => {
    const built = deriveSessionLine(input([running(), user('sửa cái nút giúp mình nhé'), bash('sed -i "s/a/b/" /r/src/a.ts'), say('Xong rồi. Bạn có muốn mình commit luôn không?'), turn(), idle()]));
    const open = [...built.units].reverse().find((x) => x.state !== 'done')!;
    expect(built.awaiting).toMatchObject({ station: open.station, unitId: open.id, text: 'Bạn có muốn mình commit luôn không?' });
  });

  it('chat mode (no superpowers) waits too', () => {
    const head = [running(), user('hello there, a question')], say1 = say('Build đã xong và test xanh.\n\nBạn có muốn mình chạy release không?');
    const l = deriveSessionLine(input([...head, say1, turn(), idle()]));
    expect(l.mode).toBe('chat');
    expect(l.awaiting).toMatchObject({ since: say1.at, text: 'Bạn có muốn mình chạy release không?' });
    expect(l.awaiting!.station).toBe(l.workers[0].station);
    expect(l.workers[0].description).toBe('Waiting for your approval');
    expect(deriveSessionLine(input([...head, say1])).awaiting ?? null).toBeNull();          // still running
    expect(deriveSessionLine(input([...head, say1, turn(), idle(), user('có, chạy đi')])).awaiting ?? null).toBeNull();
  });

  it('not when the session errored', () => {
    const err = ev({ t: 'session.updated', session: sess('error') });
    expect(deriveSessionLine(input([running(), user('hello there, a question'), say('Bạn có muốn mình chạy release không?'), turn(), err])).awaiting ?? null).toBeNull();
  });

  it('cleared once you reply, or main runs again', () => {
    const asked = [...brainstorm(), say(ASK), turn(), idle()];
    expect(deriveSessionLine(input([...asked, user('ok, viết spec đi')])).awaiting ?? null).toBeNull();
    expect(deriveSessionLine(input([...asked, running()])).awaiting ?? null).toBeNull();
    expect(deriveSessionLine(input([...asked, running()])).workers[0].description).toBe('Working');
  });

  it('reported line: reports replace the inferred superpowers units; mode superpowers', () => {
    const l = deriveSessionLine(input([running(), skill('superpowers:brainstorming', 'A'), write(SPEC), write('/r/src/x.ts'),
      rep('step', { step: 'brainstorm', title: 'R', new: true }), rep('step', { step: 'spec', spec: SPEC }), rep('step', { step: 'plan', plan: PLAN }),
      rep('tasks', { tasks: [{ id: 'T1', title: 'One' }, { id: 'T2', title: 'Two' }] }), rep('step', { step: 'build' }), rep('task', { id: 'T1', state: 'implement' })]));
    expect(brief(l)).toEqual(['idea:W1@brainstorm:done', 'spec:W1@spec:done', 'plan:W1@planned:done', 'task:W1:T1@implement:active', 'task:W1:T2@queued:waiting']);
    expect(u(l, 'spec:W1').title).toBe('A spec');
    expect(l.mode).toBe('superpowers');
    expect(l.workers[0]).toMatchObject({ ref: 'main', station: 'implement' });
  });

  it('reported line: PR commands of the work go on its rocket; a confirmed rocket leaves', () => {
    const evs = [running(), rep('step', { step: 'build', title: 'R', new: true }), bash('gh pr create --fill'), rep('step', { step: 'finish', outcome: 'pr' })];
    const l = deriveSessionLine(input(evs));
    expect(u(l, 'rocket:W1')).toMatchObject({ station: 'delivered', outcome: 'pr', prSeqs: [evs[2].seq] });
    expect(deriveSessionLine(input(evs, { confirmed: ['rocket:W1'] })).units.some((x) => x.id === 'rocket:W1')).toBe(false);
  });

  it('reported line: warns when main ran writing-plans and reported nothing for 2 minutes', () => {
    // `now` well past every fixture timestamp (ev() stamps 10:MM from a shared seq counter).
    const l = deriveSessionLine(input([running(), rep('step', { step: 'brainstorm', title: 'R', new: true }), skill('superpowers:writing-plans')], { now: '2026-09-30T12:00:00Z' }));
    expect(l.warning).toBe('Agent has not reported step Plan');
  });
});
