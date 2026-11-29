import { describe, it, expect } from 'vitest';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { EventBus } from '../src/events/bus.ts';
import type { AppEvent } from '@af/shared';

describe('EventBus', () => {
  it('persists, stamps and fans out events; a failing subscriber does not break others', () => {
    const bus = new EventBus(new Repo(openDb(':memory:')), () => '2026-09-27T00:00:00Z');
    const got: AppEvent[] = [];
    bus.subscribe(() => { throw new Error('boom'); });
    const off = bus.subscribe((e) => got.push(e));
    const e1 = bus.publish({ t: 'message.user', sessionId: 's', text: 'a', imageCount: 0 });
    off();
    bus.publish({ t: 'message.user', sessionId: 's', text: 'b', imageCount: 0 });
    expect(e1.at).toBe('2026-09-27T00:00:00Z');
    expect(got.map((e) => (e as any).text)).toEqual(['a']);
    expect(bus.since(0)).toHaveLength(2);
    expect(bus.since(e1.seq)).toHaveLength(1);
    expect(bus.lastSeq()).toBe(e1.seq + 1);
  });

  it('delivers a nested publish (from inside a subscriber) to every subscriber in seq order, not call order', () => {
    // Regression for a real bug found by e2e/m2-aidlc-dogfood.spec.ts: WorldModel's
    // `interaction.resolved` handler publishes a follow-up `slice.updated` from inside its own
    // subscriber callback. Subscriber A re-publishing must not let that nested (higher-seq)
    // event reach subscriber B before B has seen the original (lower-seq) event — the UI
    // reducer drops any event whose seq <= the last one applied, so out-of-order delivery
    // there doesn't just reorder state, it silently discards the earlier event forever.
    const bus = new EventBus(new Repo(openDb(':memory:')), () => '2026-09-27T00:00:00Z');
    const seenByB: AppEvent[] = [];
    // Subscriber A re-enters publish() the first time it sees a 'message.user' event —
    // registered before B, so a naive synchronous fan-out would let A's nested publish reach B
    // before A's own (outer) event does.
    let reentered = false;
    bus.subscribe((e) => {
      if (e.t === 'message.user' && !reentered) {
        reentered = true;
        bus.publish({ t: 'message.user', sessionId: 's', text: 'nested', imageCount: 0 });
      }
    });
    bus.subscribe((e) => seenByB.push(e));
    bus.publish({ t: 'message.user', sessionId: 's', text: 'outer', imageCount: 0 });
    expect(seenByB.map((e) => (e as any).text)).toEqual(['outer', 'nested']);
    expect(seenByB[0].seq).toBeLessThan(seenByB[1].seq);
  });
});
