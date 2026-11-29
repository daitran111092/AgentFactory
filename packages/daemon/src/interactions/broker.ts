import { randomUUID } from 'node:crypto';
import type { AgentRef, Interaction, InteractionAnswer, InteractionPayload } from '@af/shared';
import type { Repo } from '../store/repo.ts';
import type { EventBus } from '../events/bus.ts';
import { AppError } from '../util/errors.ts';

export interface RaiseRequest { projectId: string; sessionId: string | null; agentRef: AgentRef | null; sliceId?: string | null; payload: InteractionPayload }
type Waiter = { resolve: (a: InteractionAnswer) => void; reject: (e: Error) => void };

export class Broker {
  private waiters = new Map<string, Waiter>();
  constructor(private repo: Repo, private bus: EventBus, private now = () => new Date().toISOString()) {}

  request(r: RaiseRequest): { interaction: Interaction; answer: Promise<InteractionAnswer> } {
    const interaction: Interaction = {
      id: randomUUID(), projectId: r.projectId, sessionId: r.sessionId, sliceId: r.sliceId ?? null, agentRef: r.agentRef,
      kind: r.payload.kind, payload: r.payload, status: 'pending', answer: null, createdAt: this.now(), answeredAt: null,
    };
    this.repo.insertInteraction(interaction);
    const answer = new Promise<InteractionAnswer>((resolve, reject) => this.waiters.set(interaction.id, { resolve, reject }));
    answer.catch(() => {}); // callers handle rejection; avoid unhandled-rejection noise
    this.bus.publish({ t: 'interaction.raised', interaction });
    return { interaction, answer };
  }

  answer(id: string, a: InteractionAnswer): Interaction {
    const i = this.repo.getInteraction(id);
    if (!i) throw new AppError(404, 'Interaction not found');
    if (i.status !== 'pending') throw new AppError(409, 'Interaction already handled');
    if (a.kind !== i.kind) throw new AppError(400, `Expected a ${i.kind} answer`);
    const done: Interaction = { ...i, status: 'answered', answer: a, answeredAt: this.now() };
    this.repo.updateInteraction(done);
    this.bus.publish({ t: 'interaction.resolved', interaction: done });
    const w = this.waiters.get(id);
    this.waiters.delete(id);
    w?.resolve(a);
    return done;
  }

  cancelForSession(sessionId: string): void {
    for (const i of this.repo.listInteractions('pending')) if (i.sessionId === sessionId) this.expireInteraction(i);
  }

  markAllStale(): number {
    const pending = this.repo.listInteractions('pending');
    pending.forEach((i) => this.expireInteraction(i));
    return pending.length;
  }

  pending(): Interaction[] { return this.repo.listInteractions('pending'); }

  /** Marks one interaction stale if it is still pending (no-op otherwise). */
  expire(id: string): void {
    const i = this.repo.getInteraction(id);
    if (i?.status === 'pending') this.expireInteraction(i);
  }

  /**
   * Returns a map of gateKey → { interaction id, ask text } for all pending gate interactions
   * belonging to the given project. gateKey = `${sliceId}::${source}`. The text lets the
   * World Model notice a pending gate whose question changed under the same key.
   */
  gateIndexForProject(projectId: string): Map<string, { id: string; text: string }> {
    const idx = new Map<string, { id: string; text: string }>();
    for (const it of this.repo.listInteractions('pending')) {
      if (it.projectId !== projectId) continue;
      if (it.kind !== 'gate') continue;
      const { source, text } = it.payload as { source: string; text: string };
      idx.set(`${it.sliceId}::${source}`, { id: it.id, text });
    }
    return idx;
  }

  private expireInteraction(i: Interaction): void {
    const stale: Interaction = { ...i, status: 'stale', answeredAt: this.now() };
    this.repo.updateInteraction(stale);
    this.bus.publish({ t: 'interaction.resolved', interaction: stale });
    const w = this.waiters.get(i.id);
    this.waiters.delete(i.id);
    w?.reject(new Error('Interaction expired'));
  }
}
