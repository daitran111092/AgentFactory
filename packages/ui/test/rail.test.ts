import { describe, it, expect } from 'vitest';
import type { SessionLineDTO } from '@af/shared';
import { waitingOnRail } from '../src/sidebar/rail.ts';
import { question, session } from './helpers/world.ts';

const line = (sessionId: string, since: string | null): SessionLineDTO => ({
  sessionId, mode: 'chat', units: [], workers: [], asks: [], recent: [], warning: null, updatedAt: 'x',
  awaiting: since ? { station: 'plan' as never, since, text: 't' } : null,
});
const sessions = { a: session('a', { title: 'Alpha' }), b: session('b', { title: 'Beta' }), c: session('c', { title: 'Gamma' }) };

describe('waitingOnRail', () => {
  it('is empty when nothing waits', () => {
    expect(waitingOnRail({ sessions, lines: { a: line('a', null) }, interactions: {} })).toEqual({ wave: null, ask: null });
  });
  it('lists 👋 sessions longest-waiting first', () => {
    const r = waitingOnRail({ sessions, lines: { a: line('a', '2026-10-05T10:00:00Z'), b: line('b', '2026-10-05T09:00:00Z'), c: line('c', null) }, interactions: {} });
    expect(r.wave).toEqual({ ids: ['b', 'a'], titles: ['Beta', 'Alpha'], oldest: 'b' });
    expect(r.ask).toBeNull();
  });
  it('lists 💬 sessions by earliest pending createdAt, ignoring gates and unknown sessions', () => {
    const r = waitingOnRail({
      sessions, lines: {},
      interactions: {
        q1: question('q1', 'a', 'x', { createdAt: '2026-10-05T10:00:00Z' }),
        q2: question('q2', 'b', 'x', { createdAt: '2026-10-05T08:00:00Z' }),
        q3: question('q3', 'a', 'x', { createdAt: '2026-10-05T07:00:00Z' }),
        q4: question('q4', 'zzz', 'x', { createdAt: '2026-10-05T01:00:00Z' }),
        g: question('g', null as never, 'x'),
      },
    });
    expect(r.ask).toEqual({ ids: ['a', 'b'], titles: ['Alpha', 'Beta'], oldest: 'a' });
  });
  it('ignores line entries of removed sessions', () => {
    expect(waitingOnRail({ sessions: {}, lines: { a: line('a', '2026-10-05T10:00:00Z') }, interactions: {} }).wave).toBeNull();
  });
  it('compares instants across timezone offsets and breaks ties by id', () => {
    // 10:00+07:00 = 03:00Z is older than 09:00Z, though it sorts later as a string.
    const r = waitingOnRail({ sessions, lines: { a: line('a', '2026-10-05T09:00:00Z'), b: line('b', '2026-10-05T10:00:00+07:00'), c: line('c', '2026-10-05T10:00:00+07:00') }, interactions: {} });
    expect(r.wave!.ids).toEqual(['b', 'c', 'a']);
    const q = waitingOnRail({ sessions, lines: {}, interactions: {
      q1: question('q1', 'a', 'x', { createdAt: '2026-10-05T09:00:00Z' }),
      q2: question('q2', 'b', 'x', { createdAt: '2026-10-05T10:00:00+07:00' }),
    } });
    expect(q.ask!.oldest).toBe('b');
  });
  it('treats unparsable timestamps as newest', () => {
    const r = waitingOnRail({ sessions, lines: { a: line('a', 'garbage'), b: line('b', '2026-10-05T09:00:00Z') }, interactions: {} });
    expect(r.wave!.oldest).toBe('b');
  });
});
