import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { EventBus } from '../src/events/bus.ts';
import { Broker } from '../src/interactions/broker.ts';
import { PermissionService } from '../src/interactions/permission.ts';

let repo: Repo, broker: Broker, svc: PermissionService, waiting: [string, boolean][], cwd: string;
beforeEach(() => {
  repo = new Repo(openDb(':memory:')); broker = new Broker(repo, new EventBus(repo)); waiting = [];
  cwd = mkdtempSync(join(tmpdir(), 'af-perm-'));
  const p = repo.upsertProject(cwd);
  repo.insertSession({ id: 's', projectId: p.id, sliceId: null, cwd, claudeSessionId: null, runner: 'cli', state: 'running', title: 't',
    tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false, createdAt: 'x', updatedAt: 'x' });
  svc = new PermissionService({ repo, broker, onWaiting: (s, w) => waiting.push([s, w]), agentRefOf: () => 'sub:task1' });
});
const next = () => broker.pending()[0];

describe('PermissionService', () => {
  it('turns AskUserQuestion into a question and returns answers in updatedInput', async () => {
    const input = { questions: [{ question: 'Tea or coffee?', header: 'Drink', options: [{ label: 'Tea' }, { label: 'Coffee' }], multiSelect: false }] };
    const p = svc.handle({ sessionId: 's', toolName: 'AskUserQuestion', input, toolUseId: 'q1' });
    await Promise.resolve();
    expect(next()).toMatchObject({ kind: 'question', agentRef: 'sub:task1', payload: { questions: [{ question: 'Tea or coffee?' }] } });
    broker.answer(next().id, { kind: 'question', answers: { 'Tea or coffee?': 'Coffee' } });
    await expect(p).resolves.toEqual({ behavior: 'allow', updatedInput: { ...input, answers: { 'Tea or coffee?': 'Coffee' } } });
    expect(waiting).toEqual([['s', true], ['s', false]]);
  });

  it('denies with the user message or a default', async () => {
    const p = svc.handle({ sessionId: 's', toolName: 'Bash', input: { command: 'rm -rf x' }, toolUseId: 't' });
    await Promise.resolve();
    broker.answer(next().id, { kind: 'permission', decision: 'deny' });
    await expect(p).resolves.toEqual({ behavior: 'deny', message: 'The user denied this action.' });
  });

  it('allow_always writes a rule and allows', async () => {
    const p = svc.handle({ sessionId: 's', toolName: 'Bash', input: { command: 'pnpm test' }, toolUseId: 't' });
    await Promise.resolve();
    broker.answer(next().id, { kind: 'permission', decision: 'allow_always' });
    await expect(p).resolves.toEqual({ behavior: 'allow', updatedInput: { command: 'pnpm test' } });
    expect(existsSync(join(cwd, '.claude', 'settings.local.json'))).toBe(true);
  });

  it('factory MCP tools are allowed without a prompt', async () => {
    await expect(svc.handle({ sessionId: 's', toolName: 'mcp__factory__step', input: { step: 'build' }, toolUseId: 'r1' }))
      .resolves.toEqual({ behavior: 'allow', updatedInput: { step: 'build' } });
    expect(broker.pending()).toHaveLength(0);
    expect(waiting).toEqual([]);
  });

  it('denies unknown sessions and expired interactions', async () => {
    await expect(svc.handle({ sessionId: 'nope', toolName: 'Bash', input: {}, toolUseId: null })).resolves.toMatchObject({ behavior: 'deny' });
    const p = svc.handle({ sessionId: 's', toolName: 'Bash', input: {}, toolUseId: null });
    await Promise.resolve();
    broker.cancelForSession('s');
    await expect(p).resolves.toEqual({ behavior: 'deny', message: 'The session was stopped before the user answered.' });
  });

  it('ask() returns the raw answer, null when stopped / aborted / unknown, and never writes rules', async () => {
    const p = svc.ask({ sessionId: 's', toolName: 'Bash', input: { command: 'pnpm test' }, toolUseId: 't' });
    await Promise.resolve();
    broker.answer(next().id, { kind: 'permission', decision: 'allow_always' });
    await expect(p).resolves.toEqual({ kind: 'permission', decision: 'allow_always' });
    expect(existsSync(join(cwd, '.claude', 'settings.local.json'))).toBe(false);
    const ac = new AbortController();
    const q = svc.ask({ sessionId: 's', toolName: 'Bash', input: {}, toolUseId: 'u' }, ac.signal);
    await Promise.resolve();
    ac.abort();
    await expect(q).resolves.toBeNull();
    await expect(svc.ask({ sessionId: 'nope', toolName: 'Bash', input: {}, toolUseId: null })).resolves.toBeNull();
  });
});
