import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { EventBus } from '../src/events/bus.ts';
import { Broker } from '../src/interactions/broker.ts';
import type { AppEvent } from '@af/shared';

let repo: Repo, bus: EventBus, broker: Broker, events: AppEvent[];
beforeEach(() => {
  repo = new Repo(openDb(':memory:')); bus = new EventBus(repo); broker = new Broker(repo, bus);
  events = []; bus.subscribe((e) => events.push(e));
});
const perm = { kind: 'permission' as const, toolName: 'Bash', input: { command: 'ls' }, toolUseId: 't1' };

describe('Broker', () => {
  it('raises, answers and resolves the waiting promise', async () => {
    const { interaction, answer } = broker.request({ projectId: 'p', sessionId: 's', agentRef: 'main', payload: perm });
    expect(events.at(-1)).toMatchObject({ t: 'interaction.raised' });
    expect(broker.pending()).toHaveLength(1);
    broker.answer(interaction.id, { kind: 'permission', decision: 'allow' });
    await expect(answer).resolves.toEqual({ kind: 'permission', decision: 'allow' });
    expect(events.at(-1)).toMatchObject({ t: 'interaction.resolved', interaction: { status: 'answered' } });
    expect(broker.pending()).toHaveLength(0);
  });

  it('rejects a second answer with 409 and a wrong kind with 400', () => {
    const { interaction } = broker.request({ projectId: 'p', sessionId: 's', agentRef: 'main', payload: perm });
    expect(() => broker.answer(interaction.id, { kind: 'question', answers: {} })).toThrow(expect.objectContaining({ status: 400 }));
    broker.answer(interaction.id, { kind: 'permission', decision: 'deny' });
    expect(() => broker.answer(interaction.id, { kind: 'permission', decision: 'allow' })).toThrow(expect.objectContaining({ status: 409 }));
    expect(() => broker.answer('nope', { kind: 'permission', decision: 'allow' })).toThrow(expect.objectContaining({ status: 404 }));
  });

  it('expires pending interactions of a session and on boot', async () => {
    const a = broker.request({ projectId: 'p', sessionId: 's1', agentRef: 'main', payload: perm });
    const b = broker.request({ projectId: 'p', sessionId: 's2', agentRef: 'main', payload: perm });
    broker.cancelForSession('s1');
    await expect(a.answer).rejects.toThrow(/expired/);
    expect(repo.getInteraction(a.interaction.id)?.status).toBe('stale');
    expect(broker.markAllStale()).toBe(1);
    await expect(b.answer).rejects.toThrow(/expired/);
    expect(broker.pending()).toHaveLength(0);
  });
});
