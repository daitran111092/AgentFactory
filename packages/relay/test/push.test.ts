import { describe, it, expect } from 'vitest';
import type { CompanionState, AgentItem } from '@af/shared';
import { AgentPusher } from '../src/push.ts';
import { loadRelayConfig } from '../src/config.ts';

const item = (id: string, sessionId?: string): AgentItem => ({ id, kind: 'blocked', project: 'p', title: 't', since: 'x', ...(sessionId ? { sessionId } : {}) });
const dev = (id: string, fcmToken: string | null, notify = true) => ({ id, name: id, tokenHash: 'h' + id, fcmToken, notify, pairedAt: 'x' });
function st(opts: { ids?: string[]; title?: string; quiet?: boolean; active?: AgentItem[]; low?: AgentItem[]; devices?: any[] }): CompanionState {
  const ids = opts.ids;
  return {
    devices: opts.devices ?? [dev('d1', 't1')], pairing: null,
    agents: { kind: 'agents', generatedAt: 'x', data: {
      active: opts.active ?? (ids ?? []).map((i) => item(i, 'sess-' + i)), lowPriority: opts.low ?? [], inReview: [], running: [],
      alert: ids ? { ids, count: ids.length, title: opts.title ?? 'A' } : null, quiet: opts.quiet ?? false } },
  } as unknown as CompanionState;
}
function setup() {
  const sent: { token: string; body: string; sessionId?: string }[] = [];
  let t = 0;
  const timers: { at: number; fn: () => void }[] = [];
  const p = new AgentPusher(async (m) => { sent.push(m); }, () => t, ((fn: () => void, ms: number) => { timers.push({ at: t + ms, fn }); return 0 as any; }) as any);
  const advance = (ms: number) => { t += ms; for (const x of timers.filter((x) => x.at <= t)) { timers.splice(timers.indexOf(x), 1); x.fn(); } };
  return { p, sent, advance };
}

describe('AgentPusher', () => {
  it('sends once for a live alert, with body and sessionId', () => {
    const { p, sent } = setup();
    p.onState(st({ ids: ['s:1'] }), true);
    expect(sent).toEqual([{ token: 't1', body: '1 đang chờ · A', sessionId: 'sess-s:1' }]);
    p.onState(st({ ids: ['s:1'] }), true);
    expect(sent).toHaveLength(1);
  });
  it('ignores non-live state, and seeds pushed so a live frame with same ids does not send', () => {
    const { p, sent } = setup();
    p.onState(st({ ids: ['s:1'] }), false);
    expect(sent).toHaveLength(0);
    p.onState(st({ ids: ['s:1'] }), true);
    expect(sent).toHaveLength(0);
  });
  it('quiet sends nothing, and later non-quiet same ids sends nothing', () => {
    const { p, sent } = setup();
    p.onState(st({ ids: ['s:1'], quiet: true }), true);
    p.onState(st({ ids: ['s:1'] }), true);
    expect(sent).toHaveLength(0);
  });
  it('skips devices with notify false or no token', () => {
    const { p, sent } = setup();
    p.onState(st({ ids: ['s:1'], devices: [dev('a', 'ta', false), dev('b', null), dev('c', 'tc')] }), true);
    expect(sent.map((s) => s.token)).toEqual(['tc']);
  });
  it('rate limits to one per 60s, sending the latest alert when the window ends', () => {
    const { p, sent, advance } = setup();
    p.onState(st({ ids: ['s:1'], title: 'A' }), true);
    advance(10_000);
    p.onState(st({ ids: ['s:2'], title: 'B' }), true);
    expect(sent).toHaveLength(1);
    advance(49_999);
    expect(sent).toHaveLength(1);
    advance(1);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.body).toBe('1 đang chờ · B');
  });
  it('trims pushed to present ids so a returning alert pushes again', () => {
    const { p, sent, advance } = setup();
    p.onState(st({ ids: ['s:1'] }), true);
    p.onState(st({}), true); // alert gone, id no longer present
    advance(60_000);
    p.onState(st({ ids: ['s:1'] }), true);
    expect(sent).toHaveLength(2);
  });
  it('a held push uses the latest devices, not the ones seen at alert time', () => {
    const { p, sent, advance } = setup();
    p.onState(st({ ids: ['s:1'], devices: [dev('d1', 't1'), dev('d2', 't2')] }), true);
    expect(sent).toHaveLength(2);
    advance(10_000);
    p.onState(st({ ids: ['s:2'], devices: [dev('d1', 't1'), dev('d2', 't2')] }), true); // held
    advance(10_000);
    // d1 turned notify off, d2 revoked; no new alert in this state.
    p.onState(st({ ids: ['s:2'], devices: [dev('d1', 't1', false)] }), true);
    advance(40_000);
    expect(sent).toHaveLength(2);
  });
  it('a held push also sees devices from a non-live state without agents', () => {
    const { p, sent, advance } = setup();
    p.onState(st({ ids: ['s:1'] }), true);
    advance(10_000);
    p.onState(st({ ids: ['s:2'] }), true); // held
    p.onState({ devices: [], pairing: null } as unknown as CompanionState, false);
    advance(50_000);
    expect(sent).toHaveLength(1);
  });
  it('does not re-push an alert whose ids are not in active or lowPriority', () => {
    const { p, sent, advance } = setup();
    for (let i = 0; i < 3; i++) { p.onState(st({ ids: ['x'], active: [], low: [] }), true); advance(70_000); }
    expect(sent).toHaveLength(1);
  });
  it('a failing send does not stop other devices', async () => {
    const got: string[] = [];
    const p = new AgentPusher(async (m) => { if (m.token === 'bad') throw new Error('boom'); got.push(m.token); });
    p.onState(st({ ids: ['s:1'], devices: [dev('a', 'bad'), dev('b', 'good')] }), true);
    await new Promise((r) => setTimeout(r, 0));
    expect(got).toEqual(['good']);
  });
});

describe('config', () => {
  it('throws on invalid FCM_SERVICE_ACCOUNT_JSON', () => {
    expect(() => loadRelayConfig({ RELAY_BRIDGE_SECRET: 's', FCM_SERVICE_ACCOUNT_JSON: '{bad' })).toThrow();
  });
  it('parses valid JSON, null when unset', () => {
    expect(loadRelayConfig({ RELAY_BRIDGE_SECRET: 's', FCM_SERVICE_ACCOUNT_JSON: '{"a":1}' }).fcmServiceAccount).toEqual({ a: 1 });
    expect(loadRelayConfig({ RELAY_BRIDGE_SECRET: 's' }).fcmServiceAccount).toBeNull();
  });
});
