import { describe, it, expect } from 'vitest';
import { RelayView, MESSAGE_BUFFER } from '../src/view.ts';
import type { AppEvent, SessionDTO } from '@af/shared';

const at = '2026-10-03T00:00:00.000Z';
const ev = (body: any, seq: number): AppEvent => ({ ...body, seq, at });
const session = (id: string): SessionDTO => ({ id } as SessionDTO);

describe('RelayView', () => {
  it('tracks sessions and drops them on removal', () => {
    const v = new RelayView();
    v.apply(ev({ t: 'session.created', session: session('s1') }, 1));
    expect(v.snapshot().sessions.map(s => s.id)).toEqual(['s1']);
    v.apply(ev({ t: 'session.removed', sessionId: 's1', projectId: 'p' }, 2));
    expect(v.snapshot().sessions).toEqual([]);
  });
  it('dedups by seq: re-applying an old/equal seq is a no-op returning false', () => {
    const v = new RelayView();
    expect(v.apply(ev({ t: 'message.user', sessionId: 's1', text: 'a' }, 5))).toBe(true);
    expect(v.apply(ev({ t: 'message.user', sessionId: 's1', text: 'a' }, 5))).toBe(false);
    expect(v.apply(ev({ t: 'message.user', sessionId: 's1', text: 'b' }, 3))).toBe(false);
    expect(v.messages('s1').map((e: any) => e.text)).toEqual(['a']);
    expect(v.lastSeq).toBe(5);
  });
  it('buffers messages per session, capped at MESSAGE_BUFFER (oldest dropped)', () => {
    const v = new RelayView();
    for (let i = 1; i <= MESSAGE_BUFFER + 10; i++) v.apply(ev({ t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: `m${i}` }, i));
    const msgs = v.messages('s1');
    expect(msgs.length).toBe(MESSAGE_BUFFER);
    expect((msgs[0] as any).text).toBe(`m11`);
    expect((msgs[msgs.length - 1] as any).text).toBe(`m${MESSAGE_BUFFER + 10}`);
  });
  it('adds a pending interaction and removes it on resolve', () => {
    const v = new RelayView();
    const inter = { id: 'i1', sessionId: 's1', kind: 'question', status: 'pending' } as any;
    v.apply(ev({ t: 'interaction.raised', interaction: inter }, 1));
    expect(v.snapshot().interactions.map(i => i.id)).toEqual(['i1']);
    v.apply(ev({ t: 'interaction.resolved', interaction: { ...inter, status: 'answered' } }, 2));
    expect(v.snapshot().interactions).toEqual([]);
  });
  it('sync replaces sessions, interactions, projects and groups', () => {
    const v = new RelayView();
    v.apply({ t: 'session.created', session: { id: 'a' } as any, seq: 1, at: '' } as any);
    v.apply({ t: 'session.created', session: { id: 'b' } as any, seq: 2, at: '' } as any);
    v.replaceAll({ sessions: [{ id: 'c' } as any], interactions: [], projects: [{ id: 'p', name: 'P' }], groups: [{ id: 'g', projectId: 'p', name: 'G', createdAt: '' }] });
    const snap = v.snapshot();
    expect(snap.sessions.map((s) => s.id)).toEqual(['c']);
    expect(snap.projects).toEqual([{ id: 'p', name: 'P' }]);
    expect(snap.groups.map((g) => g.id)).toEqual(['g']);
    expect(snap.lastSeq).toBe(2);
  });
  it('snapshot says whether a sync arrived since the relay started', () => {
    const v = new RelayView();
    expect(v.snapshot().synced).toBe(false);
    v.replaceAll({ sessions: [], interactions: [], projects: [], groups: [] });
    expect(v.snapshot().synced).toBe(true);
  });
});
