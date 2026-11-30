import { describe, it, expect } from 'vitest';
import type { ChatItem } from '../src/state/reduce.ts';
import { COMPACTED_DIVIDER } from '../src/state/reduce.ts';
import {
  agentLines, cacheRemaining, compactions, effortSymbol, fmtCountdown, fmtDuration, fmtElapsed, fmtResetIn, fmtTok, fmtUsd,
  lastTurn, outputSpeed, prettyModel, quotaLevel, sessionTokens, shortToolName, todoSummary, toolActivity, toolTarget,
} from '../src/components/hud.ts';

let seq = 0;
const tool = (name: string, input: Record<string, unknown>, result: { ok: boolean; summary: string } | null = { ok: true, summary: '' }, agentRef = 'main', toolUseId = `t${++seq}`): ChatItem =>
  ({ kind: 'tool', seq: ++seq, agentRef, toolUseId, name, input, result }) as ChatItem;
const user = (): ChatItem => ({ kind: 'user', seq: ++seq, text: 'hi', imageCount: 0 });
const turn = (u: Partial<{ input: number; output: number; cacheRead: number; cacheWrite: number }>, extra: Record<string, unknown> = {}): ChatItem =>
  ({ kind: 'turn', seq: ++seq, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...u }, costUsd: null, durationMs: 0, isError: false, ...extra }) as ChatItem;

describe('formatters', () => {
  it('model, effort, tokens, cost', () => {
    expect(prettyModel('claude-opus-5-5')).toBe('Opus 5.5');
    expect(prettyModel('claude-sonnet-4-5-20250929[1m]')).toBe('Sonnet 4.5 1M');
    expect(prettyModel('gpt-5-codex')).toBe('gpt-5-codex');
    expect(effortSymbol('high')).toBe('◑');
    expect(effortSymbol(null)).toBeNull();
    expect([fmtTok(812), fmtTok(45_400), fmtTok(1_230_000), fmtTok(2_000_000)]).toEqual(['812', '45k', '1.2M', '2M']);
    expect([fmtUsd(1.234), fmtUsd(0.4567), fmtUsd(0.01234)]).toEqual(['$1.23', '$0.457', '$0.0123']);
  });
  it('durations', () => {
    expect([fmtDuration(30_000), fmtDuration(12 * 60_000), fmtDuration(65 * 60_000)]).toEqual(['<1m', '12m', '1h 5m']);
    expect([fmtResetIn(6.2 * 60_000), fmtResetIn(130 * 60_000), fmtResetIn((3 * 24 + 4) * 3_600_000)]).toEqual(['7m', '2h 10m', '3d 4h']);
    expect(fmtCountdown(200_000)).toBe('3:20');
    expect([fmtElapsed(300), fmtElapsed(42_000), fmtElapsed(135_000), fmtElapsed(3_780_000)]).toEqual(['<1s', '42s', '2m 15s', '1h 3m']);
    expect([quotaLevel(10), quotaLevel(75), quotaLevel(90)]).toEqual(['ok', 'warn', 'bad']);
  });
});

describe('session totals', () => {
  it('tokens, compactions, speed, cache countdown', () => {
    const items: ChatItem[] = [
      turn({ input: 10, output: 20, cacheRead: 100 }),
      { kind: 'divider', seq: ++seq, text: COMPACTED_DIVIDER() },
      { kind: 'divider', seq: ++seq, text: 'cleared' },
      turn({ input: 5, output: 400, cacheWrite: 50 }, { at: '2026-11-30T10:00:00Z', apiDurationMs: 10_000 }),
    ];
    expect(sessionTokens(items)).toEqual({ input: 15, output: 420, cache: 150, total: 585 });
    expect(compactions(items)).toBe(1);
    const last = lastTurn(items);
    expect(outputSpeed(last)).toBe(40);
    expect(outputSpeed(lastTurn(items.slice(0, 1)))).toBeNull();
    const t0 = Date.parse('2026-11-30T10:00:00Z');
    expect(cacheRemaining(last, t0 + 100_000)).toBe(200_000);
    expect(cacheRemaining(last, t0 + 999_000)).toBe(0);
    expect(cacheRemaining(last, t0 - 2_000)).toBe(300_000);
    expect(cacheRemaining(lastTurn(items.slice(0, 1)), t0)).toBeNull();
  });
});

describe('tools', () => {
  it('targets and names', () => {
    expect(toolTarget('Edit', { file_path: '/a/b/App.tsx' })).toBe('App.tsx');
    expect(toolTarget('Grep', { pattern: 'foo' })).toBe('foo');
    expect(toolTarget('Bash', { command: 'pnpm   test\n --run something-very-long-indeed' })).toBe('pnpm test --run something-very…');
    expect(toolTarget('WebFetch', { url: 'x' })).toBeNull();
    expect(shortToolName('mcp__factory__step')).toBe('step');
  });
  it('since the last user message: running (live only, last 2), done grouped by count, max 4 + more', () => {
    const items: ChatItem[] = [
      tool('Read', { file_path: 'old.ts' }), user(),
      tool('Read', { file_path: 'a' }), tool('Read', { file_path: 'b' }), tool('Grep', { pattern: 'x' }, { ok: false, summary: 'err' }),
      tool('Bash', { command: 'ls' }), tool('Glob', { pattern: '*' }), tool('mcp__s__ping', {}),
      tool('TodoWrite', { todos: [] }), tool('Task', {}), tool('Read', { file_path: 'sub' }, { ok: true, summary: '' }, 'sub:x'),
      tool('Write', { file_path: '/p/one.ts' }, null), tool('Edit', { file_path: '/p/two.ts' }, null), tool('Edit', { file_path: '/p/three.ts' }, null),
    ];
    const live = toolActivity(items, true);
    expect(live.running).toEqual([{ name: 'Edit', target: 'two.ts' }, { name: 'Edit', target: 'three.ts' }]);
    expect(live.done[0]).toEqual({ name: 'Read', count: 2, errors: 0 });
    expect(live.done).toHaveLength(4);
    expect(live.more).toBe(1);
    expect(live.done.find((d) => d.name === 'Grep')).toEqual({ name: 'Grep', count: 1, errors: 1 });
    expect(toolActivity(items, false).running).toEqual([]);
  });
});

describe('agents', () => {
  it('running first (with model from the Task call and elapsed), then the last 2 finished, max 3', () => {
    const now = Date.parse('2026-11-30T10:02:15Z');
    const ag = (ref: string, finished: boolean, desc = 'd'): ChatItem =>
      ({ kind: 'agent', seq: ++seq, agentRef: ref, parentRef: 'main', description: desc, agentKind: 'Explore', finished, at: '2026-11-30T10:00:00Z' }) as ChatItem;
    const items: ChatItem[] = [
      tool('Task', { model: 'haiku' }, null, 'main', 'k1'), ag('sub:k1', false, 'Finding auth code'),
      ag('sub:k2', true), ag('sub:k3', true), ag('sub:k4', true),
    ];
    const lines = agentLines(items, now, (ref) => ref === 'sub:k1');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({ kind: 'Explore', model: 'haiku', description: 'Finding auth code', running: true, elapsedMs: 135_000 });
    expect(lines.slice(1).map((l) => l.ref)).toEqual(['sub:k3', 'sub:k4']);
    expect(agentLines(items, now, () => false).every((l) => !l.running)).toBe(true);
  });
});

describe('todos', () => {
  it('TodoWrite replaces the list; current = first in_progress', () => {
    const items = [
      tool('TodoWrite', { todos: [{ content: 'old', status: 'pending' }] }),
      tool('TodoWrite', { todos: [{ content: 'A', status: 'completed' }, { content: 'Fix auth bug', status: 'in_progress' }, { content: 'C', status: 'pending' }] }),
    ];
    expect(todoSummary(items)).toEqual({ current: 'Fix auth bug', done: 1, total: 3 });
    expect(todoSummary([])).toBeNull();
  });
  it('TaskCreate appends, TaskUpdate by returned id or position', () => {
    const items = [
      tool('TaskCreate', { subject: 'One' }, { ok: true, summary: 'Task #7 created successfully' }),
      tool('TaskCreate', { description: 'Two' }, null),
      tool('TaskUpdate', { taskId: '7', status: 'done' }),
      tool('TaskUpdate', { taskId: '2', status: 'in_progress', subject: 'Two!' }),
    ];
    expect(todoSummary(items)).toEqual({ current: 'Two!', done: 1, total: 2 });
    expect(todoSummary([...items, tool('TaskUpdate', { taskId: '2', status: 'deleted' })])).toEqual({ current: null, done: 1, total: 1 });
  });
});
