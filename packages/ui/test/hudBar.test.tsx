// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { AccountDTO } from '@af/shared';
import { HudBar } from '../src/components/HudBar.tsx';
import { session } from './helpers/world.ts';
import { COMPACTED_DIVIDER, type ChatItem } from '../src/state/reduce.ts';

afterEach(cleanup);
const acc = (over: Partial<AccountDTO> = {}): AccountDTO => ({ id: 'a', vendor: 'claude', label: 'a', email: null, plan: 'pro', isDefault: true, loggedIn: true, loginPending: false, sortOrder: 0,
  fiveHour: { used: 0.37, resetsAt: new Date(Date.now() + 3600_000).toISOString() }, week: null, usageAt: null, limitedUntil: null, loginError: null, authExpired: false, ...over });

describe('HudBar', () => {
  it('shows context %, tokens, cost, 5h % and model', () => {
    const s = { ...session('s1'), ctxUsed: 84_000, ctxWindow: 200_000, tokensIn: 12_300, tokensOut: 4_100, costUsd: 1.23, model: 'opus-4' };
    render(<HudBar session={s} account={acc()} />);
    const hud = screen.getByTestId('hud-bar');
    expect(screen.getByTestId('hud-ctx')).toHaveTextContent('Context 42%');
    expect(screen.getByTestId('hud-tokens')).toHaveTextContent('Tokens 16k (in 12k, out 4k)');
    expect(hud).toHaveTextContent('$1.23');
    expect(screen.getByTestId('hud-5h')).toHaveTextContent(/5h 37% \((59m|1h 0m)\)/);
    expect(hud).toHaveTextContent('[opus-4]');
  });
  it('hides missing fields and never shows NaN', () => {
    render(<HudBar session={{ ...session('s1'), ctxUsed: null, ctxWindow: null, tokensIn: 0, tokensOut: 0, costUsd: NaN }} account={null} />);
    const hud = screen.getByTestId('hud-bar');
    expect(hud).not.toHaveTextContent('NaN');
    expect(hud).not.toHaveTextContent('Context');
    expect(screen.queryByTestId('hud-5h')).toBeNull(); // not a text match: the session age (e.g. '⏱ 1515h') contains '5h'
    expect(hud).not.toHaveTextContent('$');
  });
  it('hides 5h when the account has no usage', () => {
    render(<HudBar session={session('s1')} account={acc({ fiveHour: null })} />);
    expect(screen.queryByTestId('hud-5h')).toBeNull();
  });
  it('colours CTX by level', () => {
    const { rerender } = render(<HudBar session={{ ...session('s1'), ctxUsed: 150_000, ctxWindow: 200_000 }} account={null} />);
    expect(screen.getByTestId('hud-ctx')).toHaveClass('warn');
    rerender(<HudBar session={{ ...session('s1'), ctxUsed: 180_000, ctxWindow: 200_000 }} account={null} />);
    expect(screen.getByTestId('hud-ctx')).toHaveClass('bad');
  });
  it('hides CTX when the window is unknown', () => {
    render(<HudBar session={{ ...session('s1'), ctxUsed: 62_000, ctxWindow: null }} account={null} />);
    expect(screen.queryByTestId('hud-ctx')).toBeNull();
  });
});

describe('HudBar · claude-hud lines', () => {
  const at = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
  it('line 1: model + effort, project + git, age, speed, config counts', () => {
    const s = { ...session('s1'), model: 'claude-opus-5-5', effort: 'high' as const, createdAt: at(12 * 60_000) };
    const items: ChatItem[] = [{ kind: 'turn', seq: 1, usage: { input: 1, output: 420, cacheRead: 0, cacheWrite: 0 }, costUsd: null, durationMs: 0, isError: false, apiDurationMs: 10_000 }];
    const env = { git: { branch: 'main', dirty: true, ahead: 2, behind: 1 }, config: { claudeMd: 2, rules: 0, mcps: 4, hooks: 5 } };
    render(<HudBar session={{ ...s, vendor: 'claude' as const }} account={null} items={items} projectName="AgentFactory" env={env} />);
    expect(screen.getByTestId('hud-model')).toHaveTextContent('[Opus 5.5 ◑ high]');
    expect(screen.getByTestId('hud-project')).toHaveTextContent('AgentFactory git:(main* ↑2 ↓1)');
    expect(screen.getByTestId('hud-duration')).toHaveTextContent('⏱ 12m');
    expect(screen.getByTestId('hud-speed')).toHaveTextContent('out 42.0 tok/s');
    expect(screen.getByTestId('hud-config')).toHaveTextContent('2 CLAUDE.md · 4 MCPs · 5 hooks');
  });
  it('falls back to the project branch without env', () => {
    render(<HudBar session={session('s1')} account={null} projectBranch="dev" />);
    expect(screen.getByTestId('hud-project')).toHaveTextContent('git:(dev)');
  });
  it('line 2: breakdown at ≥85 %, 7d with colour, limit reached, cache countdown, compactions', () => {
    const s = { ...session('s1'), ctxUsed: 180_000, ctxWindow: 200_000, ctxCached: 150_000 };
    const items: ChatItem[] = [
      { kind: 'divider', seq: 1, text: COMPACTED_DIVIDER() },
      { kind: 'turn', seq: 2, usage: { input: 10, output: 20, cacheRead: 1000, cacheWrite: 0 }, costUsd: null, durationMs: 0, isError: false, at: at(100_000) },
    ];
    const week = { used: 0.91, resetsAt: new Date(Date.now() + (3 * 24 + 4) * 3_600_000 + 30_000).toISOString() };
    render(<HudBar session={s} account={acc({ fiveHour: { used: 1, resetsAt: new Date(Date.now() + 600_000).toISOString() }, week })} items={items} />);
    expect(screen.getByTestId('hud-ctx')).toHaveTextContent('(in 30k, cache 150k)');
    expect(screen.getByTestId('hud-5h')).toHaveTextContent('⚠ 5h Limit reached (resets in 10m)');
    expect(screen.getByTestId('hud-7d')).toHaveTextContent('7d 91% (3d 4h)');
    expect(screen.getByTestId('hud-7d')).toHaveClass('bad');
    expect(screen.getByTestId('hud-cache')).toHaveTextContent(/Cache ⏱ 3:(19|20)/);
    expect(screen.getByTestId('hud-compactions')).toHaveTextContent('Compactions 1');
    expect(screen.getByTestId('hud-tokens')).toHaveTextContent('Tokens 1k (in 10, out 20, cache 1k)');
  });
  it('line 3 only while there is activity: tools, agents, todos', () => {
    const base = { ...session('s1') };
    const { rerender } = render(<HudBar session={base} account={null} items={[]} />);
    expect(screen.queryByTestId('hud-line-activity')).toBeNull();
    const items: ChatItem[] = [
      { kind: 'user', seq: 1, text: 'go', imageCount: 0 },
      { kind: 'tool', seq: 2, agentRef: 'main', toolUseId: 'a', name: 'Read', input: { file_path: '/x/a.ts' }, result: { ok: true, summary: '' } },
      { kind: 'tool', seq: 3, agentRef: 'main', toolUseId: 'b', name: 'Edit', input: { file_path: '/x/App.tsx' }, result: null },
      { kind: 'tool', seq: 4, agentRef: 'main', toolUseId: 'k', name: 'Task', input: { model: 'haiku' }, result: null },
      { kind: 'agent', seq: 5, agentRef: 'sub:k', parentRef: 'main', description: 'Finding auth', agentKind: 'explore', finished: false, at: at(135_000) },
      { kind: 'tool', seq: 6, agentRef: 'main', toolUseId: 'w', name: 'TodoWrite', input: { todos: [{ content: 'A', status: 'completed' }, { content: 'Fix bug', status: 'in_progress' }] }, result: { ok: true, summary: '' } },
    ];
    rerender(<HudBar session={{ ...base, state: 'running' }} account={null} items={items} runningAgents="sub:k" />);
    expect(screen.getByTestId('hud-tools')).toHaveTextContent('◐ Edit: App.tsx ✓ Read');
    expect(screen.getByTestId('hud-agents')).toHaveTextContent(/◐ explore \[haiku\]: Finding auth \(2m 1[56]s\)/);
    expect(screen.getByTestId('hud-todos')).toHaveTextContent('▸ Fix bug (1/2)');
  });
});

describe('HudBar · review fixes', () => {
  it('hides the cache countdown mid-turn and Claude config counts for other vendors', () => {
    const items: ChatItem[] = [{ kind: 'turn', seq: 1, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, costUsd: null, durationMs: 0, isError: false, at: new Date().toISOString() }];
    const env = { git: null, config: { claudeMd: 1, rules: 0, mcps: 0, hooks: 0 } };
    const { rerender } = render(<HudBar session={{ ...session('s1'), state: 'running' }} account={null} items={items} env={env} />);
    expect(screen.queryByTestId('hud-cache')).toBeNull();
    expect(screen.getByTestId('hud-config')).toBeInTheDocument();
    rerender(<HudBar session={{ ...session('s1'), vendor: 'codex' }} account={null} items={items} env={env} />);
    expect(screen.queryByTestId('hud-config')).toBeNull();
  });
});
