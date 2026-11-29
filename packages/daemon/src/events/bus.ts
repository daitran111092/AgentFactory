import type { AppEvent, AppEventBody } from '@af/shared';
import type { Repo } from '../store/repo.ts';

export class EventBus {
  private subs = new Set<(e: AppEvent) => void>();
  // FIFO of events already stamped with a seq (via repo.insertEvent) but not yet fanned out to
  // subscribers — see the reentrancy note on `publish` below.
  private queue: AppEvent[] = [];
  private draining = false;
  constructor(private repo: Repo, private now = () => new Date().toISOString()) {}

  /**
   * Stamps and persists the event (seq assignment is always immediate and in call order, so the
   * returned AppEvent's `seq`/`at` are correct the instant this returns), then fans it out to
   * subscribers.
   *
   * A subscriber is allowed to call `publish` again from inside its callback (WorldModel's
   * `interaction.resolved` handler does this, publishing a follow-up `slice.updated`). Fanning
   * that nested event out immediately — synchronously, mid-iteration of the outer event's own
   * subscriber loop — would let a HIGHER-seq event reach a subscriber (e.g. the `/ws` socket
   * forwarder) before the LOWER-seq outer event does, if that subscriber happens to run later
   * in iteration order than the one that re-entered. The UI's reducer drops any event whose seq
   * is <= the last one it applied (reduce(): `if (e.seq <= s.lastSeq) return s`), so an
   * out-of-order delivery like that doesn't just reorder the update — it silently DISCARDS the
   * lower-seq event forever (observed as a gate's `interaction.resolved` never reaching the
   * client because a `slice.updated` it triggered was delivered first — see
   * e2e/m2-aidlc-dogfood.spec.ts). Queueing nested publishes and draining them strictly after
   * the current event's own fan-out finishes keeps delivery order equal to seq order for every
   * subscriber, regardless of how deep the reentrancy goes or where a given subscriber sits in
   * iteration order.
   */
  publish(body: AppEventBody): AppEvent {
    const at = this.now();
    const seq = this.repo.insertEvent(body, at);
    const ev = { ...body, seq, at } as AppEvent;
    this.queue.push(ev);
    this.drain();
    return ev;
  }

  private drain(): void {
    if (this.draining) return; // reentrant: the in-progress drain() below will reach this event
    this.draining = true;
    try {
      let next: AppEvent | undefined;
      while ((next = this.queue.shift()) !== undefined) {
        for (const fn of this.subs) {
          try { fn(next); } catch (err) { console.error('[bus] subscriber failed', err); }
        }
      }
    } finally {
      this.draining = false;
    }
  }

  subscribe(fn: (e: AppEvent) => void): () => void {
    this.subs.add(fn);
    return () => { this.subs.delete(fn); };
  }

  since(seq: number): AppEvent[] { return this.repo.eventsSince(seq); }
  lastSeq(): number { return this.repo.lastSeq(); }
}
