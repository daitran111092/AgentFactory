import { describe, it, expect, vi } from 'vitest';
import { BridgeClient, type RelaySocket } from '../../src/bridge/client.ts';
import { EventBus } from '../../src/events/bus.ts';

// Minimal in-memory Repo double for EventBus (seq + since).
function fakeRepo() {
  const events: any[] = []; let seq = 0;
  return {
    insertEvent: (body: any, at: string) => { seq += 1; events.push({ ...body, seq, at }); return seq; },
    eventsSince: (s: number) => events.filter(e => e.seq > s),
    lastSeq: () => seq,
  } as any;
}
function fakeSocket(): RelaySocket & { emitOpen(): void; emitMessage(d: string): void; sent: string[] } {
  let onMsg = (_: string) => {}, onOpen = () => {}, onClose = () => {};
  return {
    sent: [] as string[],
    send(d) { (this as any).sent.push(d); },
    close() { onClose(); },
    onMessage(fn) { onMsg = fn; }, onOpen(fn) { onOpen = fn; }, onClose(fn) { onClose = fn; },
    emitOpen() { onOpen(); }, emitMessage(d) { onMsg(d); },
  };
}

describe('BridgeClient', () => {
  it('on open sends hello then pushes redacted events; drops tool detail', () => {
    const bus = new EventBus(fakeRepo());
    const sock = fakeSocket();
    const client = new BridgeClient({ cfg: { relayUrl: 'wss://x', bridgeSecret: 's' }, bus, connect: () => sock, onCmd: () => {}, schedule: () => {} });
    client.start(); sock.emitOpen();
    bus.publish({ t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'hi' });
    bus.publish({ t: 'tool.called', sessionId: 's1', agentRef: 'main', toolUseId: 't', name: 'Bash', input: { command: 'x' } });
    const kinds = sock.sent.map(s => JSON.parse(s).t);
    expect(kinds[0]).toBe('hello');
    const events = sock.sent.map(s => JSON.parse(s)).filter(m => m.t === 'event');
    expect(events).toHaveLength(1);
    expect(events[0].event.t).toBe('message.assistant');
  });
  it('reconnect replays missed events (no duplicates below ack)', () => {
    const bus = new EventBus(fakeRepo());
    const sock = fakeSocket();
    const client = new BridgeClient({ cfg: { relayUrl: 'wss://x', bridgeSecret: 's' }, bus, connect: () => sock, onCmd: () => {}, schedule: () => {} });
    client.start(); sock.emitOpen();
    bus.publish({ t: 'message.user', sessionId: 's1', text: 'a', imageCount: 0 }); // seq 1
    bus.publish({ t: 'message.user', sessionId: 's1', text: 'b', imageCount: 0 }); // seq 2
    sock.emitMessage(JSON.stringify({ t: 'ack', seq: 1 }));
    sock.sent.length = 0;
    // reconnect: hello carries lastAcked, then replay since 1 → only seq 2
    sock.emitOpen();
    const hello = JSON.parse(sock.sent[0]);
    expect(hello).toEqual({ t: 'hello', lastSeq: 1 });
    const replayed = sock.sent.map(s => JSON.parse(s)).filter(m => m.t === 'event').map(m => m.event.seq);
    expect(replayed).toEqual([2]);
  });
  it('fresh client skips replay (the sync covers the state)', () => {
    const bus = new EventBus(fakeRepo());
    for (const text of ['a', 'b', 'c']) bus.publish({ t: 'message.user', sessionId: 's1', text, imageCount: 0 });
    const sock = fakeSocket();
    const client = new BridgeClient({ cfg: { relayUrl: 'wss://x', bridgeSecret: 's' }, bus, connect: () => sock, onCmd: () => {}, schedule: () => {} });
    client.start(); sock.emitOpen();
    expect(sock.sent.map(s => JSON.parse(s)).filter(m => m.t === 'event')).toHaveLength(0);
    expect(JSON.parse(sock.sent[0])).toEqual({ t: 'hello', lastSeq: 3 });
  });
  it('sends hello then sync on open', () => {
    const bus = new EventBus(fakeRepo());
    const sock = fakeSocket();
    const snap = { sessions: [{ id: 's1' }], interactions: [], projects: [{ id: 'p', name: 'P' }], groups: [] } as any;
    const client = new BridgeClient({ cfg: { relayUrl: 'wss://x', bridgeSecret: 's' }, bus, connect: () => sock, onCmd: () => {}, schedule: () => {}, sync: () => snap });
    client.start(); sock.emitOpen();
    expect(JSON.parse(sock.sent[0]).t).toBe('hello');
    expect(JSON.parse(sock.sent[1])).toEqual({ t: 'sync', ...snap });
  });
  it('routes inbound cmd frames to onCmd', () => {
    const bus = new EventBus(fakeRepo());
    const sock = fakeSocket(); const onCmd = vi.fn();
    const client = new BridgeClient({ cfg: { relayUrl: 'wss://x', bridgeSecret: 's' }, bus, connect: () => sock, onCmd, schedule: () => {} });
    client.start(); sock.emitOpen();
    sock.emitMessage(JSON.stringify({ t: 'cmd', cmd: { t: 'sendMessage', sessionId: 's1', text: 'go' } }));
    expect(onCmd).toHaveBeenCalledWith({ t: 'sendMessage', sessionId: 's1', text: 'go' });
  });
  it('backoff grows and caps at 30s', () => {
    const bus = new EventBus(fakeRepo());
    const client = new BridgeClient({ cfg: { relayUrl: 'wss://x', bridgeSecret: 's' }, bus, connect: () => fakeSocket(), onCmd: () => {}, schedule: () => {} });
    expect(client.backoffMs(0)).toBeLessThanOrEqual(1000);
    expect(client.backoffMs(10)).toBe(30_000);
  });
  it('stop() prevents a scheduled reconnect from reopening', () => {
    const bus = new EventBus(fakeRepo());
    const sock = fakeSocket(); const connect = vi.fn(() => sock);
    const scheduled: Array<() => void> = [];
    const client = new BridgeClient({ cfg: { relayUrl: 'wss://x', bridgeSecret: 's' }, bus, connect, onCmd: () => {}, schedule: (fn) => { scheduled.push(fn); } });
    client.start(); sock.emitOpen();
    sock.close(); // drop -> reconnect scheduled
    expect(scheduled).toHaveLength(1);
    client.stop();
    scheduled[0]();
    expect(connect).toHaveBeenCalledTimes(1);
  });
  it('ignores a stale socket close after reconnect', () => {
    const bus = new EventBus(fakeRepo());
    const s1 = fakeSocket(), s2 = fakeSocket(); const socks = [s1, s2];
    const scheduled: Array<() => void> = [];
    const client = new BridgeClient({ cfg: { relayUrl: 'wss://x', bridgeSecret: 's' }, bus, connect: () => socks.shift()!, onCmd: () => {}, schedule: (fn) => { scheduled.push(fn); } });
    client.start(); s1.emitOpen();
    s1.close(); scheduled[0](); s2.emitOpen();
    s1.close(); // stale close: must not null current socket or schedule another reconnect
    expect(scheduled).toHaveLength(1);
    bus.publish({ t: 'message.user', sessionId: 's1', text: 'x', imageCount: 0 });
    expect(s2.sent.map(x => JSON.parse(x).t)).toEqual(['hello', 'event']);
  });
  it('sendToRelay writes to the open socket', () => {
    const bus = new EventBus(fakeRepo()); const sock = fakeSocket();
    const c = new BridgeClient({ cfg: { relayUrl: 'wss://x', bridgeSecret: 's' }, bus, connect: () => sock, onCmd: () => {}, schedule: () => {} });
    c.start(); sock.emitOpen(); sock.sent.length = 0;
    c.sendToRelay({ t: 'history', reqId: 'r', sessionId: 's1', events: [] });
    expect(JSON.parse(sock.sent[0]).t).toBe('history');
  });
  it('ignores null / non-object frames', () => {
    const bus = new EventBus(fakeRepo()); const sock = fakeSocket(); const onCmd = vi.fn();
    new BridgeClient({ cfg: { relayUrl: 'wss://x', bridgeSecret: 's' }, bus, connect: () => sock, onCmd, schedule: () => {} }).start();
    expect(() => { sock.emitMessage('null'); sock.emitMessage('5'); }).not.toThrow();
    expect(onCmd).not.toHaveBeenCalled();
  });
  it('connect throwing on (re)connect does not propagate and schedules a retry', () => {
    const bus = new EventBus(fakeRepo());
    const scheduled: Array<() => void> = [];
    const connect = vi.fn(() => { throw new Error('boom'); });
    const client = new BridgeClient({ cfg: { relayUrl: 'wss://x', bridgeSecret: 's' }, bus, connect, onCmd: () => {}, schedule: (fn) => { scheduled.push(fn); } });
    expect(() => client.start()).not.toThrow();
    expect(scheduled).toHaveLength(1);
    expect(() => scheduled[0]()).not.toThrow();
    expect(connect).toHaveBeenCalledTimes(2);
    expect(scheduled).toHaveLength(2);
    client.stop();
    scheduled[1]();
    expect(connect).toHaveBeenCalledTimes(2);
  });
  it('bus.since throwing in onOpen is swallowed', () => {
    const repo = fakeRepo(); const bus = new EventBus(repo);
    repo.eventsSince = () => { throw new Error('db closed'); };
    const sock = fakeSocket();
    const client = new BridgeClient({ cfg: { relayUrl: 'wss://x', bridgeSecret: 's' }, bus, connect: () => sock, onCmd: () => {}, schedule: () => {} });
    client.start();
    expect(() => sock.emitOpen()).not.toThrow();
  });
  it('a session event with an unknown project or group re-sends the sync', () => {
    const bus = new EventBus(fakeRepo());
    const sock = fakeSocket();
    let n = 0;
    const sync = () => { n++; return { sessions: [], interactions: [], projects: [{ id: 'p1', name: 'P' }], groups: [{ id: 'g1', projectId: 'p1', name: 'G', createdAt: '' }] } as any; };
    const client = new BridgeClient({ cfg: { relayUrl: 'wss://x', bridgeSecret: 's' }, bus, connect: () => sock, onCmd: () => {}, schedule: () => {}, sync });
    client.start(); sock.emitOpen();
    bus.publish({ t: 'session.updated', session: { id: 's', projectId: 'p1', groupId: 'g1' } as any });
    expect(n).toBe(1);
    bus.publish({ t: 'session.created', session: { id: 's2', projectId: 'p9', groupId: null } as any });
    expect(n).toBe(2);
    bus.publish({ t: 'session.updated', session: { id: 's', projectId: 'p1', groupId: 'g7' } as any });
    expect(n).toBe(3);
  });
  it('a throwing sync still subscribes to live events', () => {
    const bus = new EventBus(fakeRepo());
    const sock = fakeSocket();
    const client = new BridgeClient({ cfg: { relayUrl: 'wss://x', bridgeSecret: 's' }, bus, connect: () => sock, onCmd: () => {}, schedule: () => {}, sync: () => { throw new Error('db busy'); } });
    client.start(); sock.emitOpen();
    bus.publish({ t: 'message.user', sessionId: 's1', text: 'a', imageCount: 0 });
    expect(sock.sent.map((x) => JSON.parse(x).t)).toContain('event');
  });
});
