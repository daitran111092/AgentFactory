import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeEach } from 'vitest';
import type { Interaction, SessionDTO } from '@af/shared';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';
import { EventBus } from '../../src/events/bus.ts';
import { SessionManager } from '../../src/sessions/manager.ts';
import { routeGateAnswer } from '../../src/interactions/gateRouter.ts';
import { FakeRunner } from '../fake-runner.ts';
import { stubAccounts } from '../stub-accounts.ts';

let repo: Repo, bus: EventBus, runner: FakeRunner, sessions: SessionManager;
let projectId: string, sliceId: string;

beforeEach(() => {
  repo = new Repo(openDb(':memory:'));
  bus = new EventBus(repo);
  runner = new FakeRunner();
  sessions = new SessionManager({ repo, bus, runner });
  const p = repo.registerProject({ root: '/work/proj', aidlc: 'v0.8', visible: true });
  projectId = p.id;
  sliceId = `${projectId}:SLICE-main`;
});

function gate(over: Partial<Interaction> = {}): Interaction {
  return {
    id: 'int-1', projectId, sessionId: null, sliceId, agentRef: null,
    kind: 'gate',
    payload: { kind: 'gate', text: 'Proceed to construction?', options: ['approve', 'reject'], source: 'file.md#x' },
    status: 'answered', answer: { kind: 'gate', choice: 'approve' },
    createdAt: 'x', answeredAt: 'y',
    ...over,
  };
}

function makeSession(over: Partial<SessionDTO> = {}): SessionDTO {
  return {
    id: randomUUID(), projectId, sliceId, cwd: '/work/proj', claudeSessionId: null,
    runner: 'cli', state: 'idle', title: 't', tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false,
    accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false,
    createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z',
    ...over,
  };
}

describe('routeGateAnswer', () => {
  it('sends the plain choice to the slice\'s session', async () => {
    const s = makeSession();
    repo.insertSession(s);
    const id = await routeGateAnswer({ repo, sessions }, gate());
    expect(id).toBe(s.id);
    expect(runner.last.sent.at(-1)).toEqual({ text: '[AI-DLC gate] Proceed to construction?\napprove' });
  });

  it('formats a non-empty note as "choice: note"', async () => {
    const s = makeSession();
    repo.insertSession(s);
    await routeGateAnswer({ repo, sessions }, gate({ answer: { kind: 'gate', choice: 'reject', note: 'thiếu test' } }));
    expect(runner.last.sent.at(-1)).toEqual({ text: '[AI-DLC gate] Proceed to construction?\nreject: thiếu test' });
  });

  it('treats a blank/whitespace-only note the same as no note', async () => {
    const s = makeSession();
    repo.insertSession(s);
    await routeGateAnswer({ repo, sessions }, gate({ answer: { kind: 'gate', choice: 'approve', note: '   ' } }));
    expect(runner.last.sent.at(-1)).toEqual({ text: '[AI-DLC gate] Proceed to construction?\napprove' });
  });

  it('targets the most recently updated session when several exist for the slice', async () => {
    const older = makeSession({ updatedAt: '2024-01-01T00:00:01.000Z' });
    const newer = makeSession({ updatedAt: '2024-01-02T00:00:00.000Z' });
    repo.insertSession(older);
    repo.insertSession(newer);
    const id = await routeGateAnswer({ repo, sessions }, gate());
    expect(id).toBe(newer.id);
  });

  it('creates a new session scoped to the slice when none exists', async () => {
    const id = await routeGateAnswer({ repo, sessions }, gate());
    expect(id).toBeTruthy();
    expect(runner.starts).toHaveLength(1);
    expect(repo.getSession(id!)).toMatchObject({ projectId, sliceId, cwd: '/work/proj' });
    expect(runner.starts[0].opts.prompt).toEqual({ text: '[AI-DLC gate] Proceed to construction?\napprove' });
  });

  it('a new gate session always runs on Claude (it needs the factory MCP), whatever defaultVendor says', async () => {
    const mgr = new SessionManager({ repo, bus, runner, accounts: stubAccounts('codex') });
    const id = await routeGateAnswer({ repo, sessions: mgr }, gate());
    expect(repo.getSession(id!)!.vendor).toBe('claude');
    expect(runner.starts[0].opts.vendor).toBe('claude');
  });

  it('uses the gate text (truncated to 60 chars) as the new session title', async () => {
    const longText = 'x'.repeat(80);
    const id = await routeGateAnswer(
      { repo, sessions },
      gate({ payload: { kind: 'gate', text: longText, options: ['approve'], source: 's' }, answer: { kind: 'gate', choice: 'approve' } }),
    );
    expect(repo.getSession(id!)!.title).toBe('x'.repeat(59) + '…');
  });

  it('creates a new session when the only matching one is in error state', async () => {
    const errored = makeSession({ state: 'error' });
    repo.insertSession(errored);
    const id = await routeGateAnswer({ repo, sessions }, gate());
    expect(id).not.toBe(errored.id);
    expect(runner.starts).toHaveLength(1);
    expect(repo.getSession(id!)).toMatchObject({ sliceId, state: 'running' });
  });

  it('prefers a non-error session over a more-recently-updated errored one for the slice', async () => {
    const ok = makeSession({ updatedAt: '2024-01-01T00:00:01.000Z', state: 'idle' });
    const errored = makeSession({ updatedAt: '2024-01-02T00:00:00.000Z', state: 'error' });
    repo.insertSession(ok);
    repo.insertSession(errored);
    const id = await routeGateAnswer({ repo, sessions }, gate());
    expect(id).toBe(ok.id);
    // Sends to the existing session (resuming it starts a runner process, per M1 behavior),
    // but no new SessionDTO row is created — still just the two seeded sessions.
    expect(repo.listSessions()).toHaveLength(2);
  });

  it('does not route non-gate interactions', async () => {
    const perm: Interaction = {
      id: 'int-2', projectId, sessionId: null, sliceId, agentRef: null,
      kind: 'permission', payload: { kind: 'permission', toolName: 'Bash', input: {}, toolUseId: null },
      status: 'answered', answer: { kind: 'permission', decision: 'allow' }, createdAt: 'x', answeredAt: 'y',
    };
    const id = await routeGateAnswer({ repo, sessions }, perm);
    expect(id).toBeNull();
    expect(runner.starts).toHaveLength(0);
  });

  it('does not route a gate interaction with no sliceId', async () => {
    const id = await routeGateAnswer({ repo, sessions }, gate({ sliceId: null }));
    expect(id).toBeNull();
    expect(runner.starts).toHaveLength(0);
  });
});
