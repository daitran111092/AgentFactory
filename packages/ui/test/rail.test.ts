import { describe, it, expect } from 'vitest';
import { waitingOnRail } from '../src/sidebar/rail.ts';
import { question, session, uiState } from './helpers/world.ts';

describe('waitingOnRail', () => {
  it('is null when nothing waits', () => {
    expect(waitingOnRail(uiState({ sessions: [session('a')] }))).toBeNull();
  });

  it('lists asking sessions longest-waiting first, comparing instants', () => {
    const r = waitingOnRail(uiState({
      sessions: [session('a', { title: 'A' }), session('b', { title: 'B' })],
      interactions: [question('q1', 'a', 't', { createdAt: '2026-10-02T10:00:00Z' }), question('q2', 'b', 't', { createdAt: '2026-10-02T16:30:00+07:00' })],
    }));
    expect(r).toEqual({ ids: ['b', 'a'], titles: ['B', 'A'], oldest: 'b' });
  });

  it('skips interactions of unknown sessions', () => {
    expect(waitingOnRail(uiState({ sessions: [], interactions: [question('q', 'gone')] }))).toBeNull();
  });
});
