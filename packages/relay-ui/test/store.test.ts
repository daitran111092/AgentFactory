import { describe, it, expect } from 'vitest';
import { createStore, createdSessionFor } from '../src/store.ts';
import type { AppEvent } from '@af/shared';

const at = '2026-10-03T00:00:00.000Z';
const ev = (body: any, seq: number): AppEvent => ({ ...body, seq, at });

describe('store.applyServer', () => {
  it('loads a snapshot', () => {
    const s = createStore();
    s.applyServer({ t: 'snapshot', sessions: [{ id: 's1' } as any], interactions: [], lastSeq: 3, bridgeOnline: true });
    expect(s.getState().sessions.map(x => x.id)).toEqual(['s1']);
    expect(s.getState().bridgeOnline).toBe(true);
    expect(s.getState().lastSeq).toBe(3);
  });
  it('appends message events and dedups by seq', () => {
    const s = createStore();
    s.applyServer({ t: 'snapshot', sessions: [], interactions: [], lastSeq: 0, bridgeOnline: true });
    s.applyServer({ t: 'event', event: ev({ t: 'message.user', sessionId: 's1', text: 'a' }, 1) });
    s.applyServer({ t: 'event', event: ev({ t: 'message.user', sessionId: 's1', text: 'a' }, 1) }); // dup
    expect(s.getState().messages['s1'].map((e: any) => e.text)).toEqual(['a']);
  });
  it('tracks bridge online/offline', () => {
    const s = createStore();
    s.applyServer({ t: 'bridge', online: false });
    expect(s.getState().bridgeOnline).toBe(false);
  });

  describe('history paging', () => {
    const m = (seq: number, sessionId = 's1') => ev({ t: 'message.user', sessionId, text: `m${seq}` }, seq);
    const fresh = () => { const s = createStore(); s.applyServer({ t: 'snapshot', sessions: [], interactions: [], lastSeq: 0, bridgeOnline: true }); return s; };
    const seqs = (s: ReturnType<typeof createStore>, id = 's1') => (s.getState().messages[id] ?? []).map((e) => e.seq);
    it('first page replaces, older page prepends', () => {
      const s = fresh();
      s.applyServer({ t: 'history', reqId: 'r', sessionId: 's1', events: [m(11), m(12)], hasMore: true });
      expect(seqs(s)).toEqual([11, 12]); expect(s.getState().hasMore['s1']).toBe(true);
      s.applyServer({ t: 'history', reqId: 'r', sessionId: 's1', events: [m(9), m(10)], beforeSeq: 11, hasMore: false });
      expect(seqs(s)).toEqual([9, 10, 11, 12]); expect(s.getState().hasMore['s1']).toBe(false);
    });
    it('prepend dedups by seq', () => {
      const s = fresh();
      s.applyServer({ t: 'history', reqId: 'r', sessionId: 's1', events: [m(10), m(11)], hasMore: true });
      s.applyServer({ t: 'history', reqId: 'r', sessionId: 's1', events: [m(9), m(10)], beforeSeq: 10, hasMore: true });
      expect(seqs(s)).toEqual([9, 10, 11]);
    });
    it('live event keeps hasMore', () => {
      const s = fresh();
      s.applyServer({ t: 'history', reqId: 'r', sessionId: 's1', events: [m(11)], hasMore: true });
      s.applyServer({ t: 'event', event: ev({ t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'x' }, 20) });
      expect(seqs(s)).toEqual([11, 20]); expect(s.getState().hasMore['s1']).toBe(true);
    });
    it('history for another session leaves the open one alone', () => {
      const s = fresh();
      s.applyServer({ t: 'history', reqId: 'r', sessionId: 's1', events: [m(1)], hasMore: false });
      s.applyServer({ t: 'history', reqId: 'r', sessionId: 's2', events: [m(5, 's2')], hasMore: true });
      expect(seqs(s)).toEqual([1]); expect(s.getState().hasMore['s1']).toBe(false);
    });
    it('ignores an older page that does not continue from the oldest shown (another phone asked)', () => {
      const s = fresh();
      s.applyServer({ t: 'history', reqId: 'r', sessionId: 's1', events: [m(91), m(92)], hasMore: true });
      s.applyServer({ t: 'history', reqId: 'x', sessionId: 's1', events: [m(40), m(41)], beforeSeq: 50, hasMore: true });
      expect(seqs(s)).toEqual([91, 92]);
    });
    it('counts history replies and errors per session (historyTick)', () => {
      const s = fresh();
      s.applyServer({ t: 'history', reqId: 's1', sessionId: 's1', events: [m(5)], hasMore: true });
      expect(s.getState().historyTick['s1']).toBe(1);
      s.applyServer({ t: 'error', message: 'Mac offline', reqId: 's1:5' });
      expect(s.getState().historyTick['s1']).toBe(2);
    });
  });
  describe('sync + cache', () => {
    const list = { sessions: [{ id: 'c1' } as any], interactions: [], projects: [{ id: 'p', name: 'P' }], groups: [] };
    it('snapshot keeps messages and hasMore', () => {
      const s = createStore();
      s.applyServer({ t: 'snapshot', sessions: [], interactions: [], lastSeq: 0, bridgeOnline: true });
      s.applyServer({ t: 'history', reqId: 's1', sessionId: 's1', events: [ev({ t: 'message.user', sessionId: 's1', text: 'a' }, 4)], hasMore: true });
      s.applyServer({ t: 'snapshot', sessions: [{ id: 's1' } as any], interactions: [], lastSeq: 9, bridgeOnline: true, projects: [{ id: 'p', name: 'P' }], groups: [] });
      expect(s.getState().messages['s1']).toHaveLength(1);
      expect(s.getState().hasMore['s1']).toBe(true);
      expect(s.getState().projects).toEqual([{ id: 'p', name: 'P' }]);
    });
    it('cached list shows until the first snapshot', () => {
      const s = createStore();
      expect(s.getState().synced).toBe(false);
      s.applyCached(list);
      expect(s.getState().sessions.map((x) => x.id)).toEqual(['c1']);
      expect(s.getState().synced).toBe(false);
      s.applyServer({ t: 'snapshot', sessions: [{ id: 'live' } as any], interactions: [], lastSeq: 1, bridgeOnline: true, projects: [], groups: [] });
      expect(s.getState().synced).toBe(true);
    });
    it('cached list never overwrites a live snapshot', () => {
      const s = createStore();
      s.applyServer({ t: 'snapshot', sessions: [{ id: 'live' } as any], interactions: [], lastSeq: 1, bridgeOnline: true, projects: [], groups: [] });
      s.applyCached(list);
      expect(s.getState().sessions.map((x) => x.id)).toEqual(['live']);
    });
    it('a snapshot from a relay that has no sync yet keeps the cached list', () => {
      const s = createStore();
      s.applyCached(list);
      s.applyServer({ t: 'snapshot', sessions: [], interactions: [], lastSeq: 0, bridgeOnline: false, projects: [], groups: [], synced: false });
      expect(s.getState().sessions.map((x) => x.id)).toEqual(['c1']);
      expect(s.getState().synced).toBe(false);
      expect(s.getState().bridgeOnline).toBe(false);
    });
  });
});

describe('new session replies', () => {
  it('remembers created and new: errors; createdSessionFor matches only our reqId', () => {
    const s = createStore();
    s.applyServer({ t: 'created', reqId: 'new:other', sessionId: 'x' });
    expect(createdSessionFor(s.getState(), 'new:mine')).toBeUndefined();
    s.applyServer({ t: 'created', reqId: 'new:mine', sessionId: 's7' });
    expect(createdSessionFor(s.getState(), 'new:mine')).toBe('s7');
    s.applyServer({ t: 'error', message: 'Project not found', reqId: 'new:mine' });
    expect(s.getState().createErrors['new:mine']).toBe('Project not found');
    expect(s.getState().historyTick['new']).toBeUndefined();
  });
});
