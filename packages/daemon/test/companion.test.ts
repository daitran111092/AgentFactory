import { describe, it, expect, vi, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import Fastify from 'fastify';
import { CompanionStore } from '../src/companion/store.ts';
import { registerCompanionRoutes } from '../src/http/companion-routes.ts';
import { AppError } from '../src/util/errors.ts';
import { BridgeClient, type RelaySocket } from '../src/bridge/client.ts';
import { buildBridgeSync } from '../src/bridge/sync.ts';
import { makeDispatcher } from '../src/bridge/dispatch.ts';
import { EventBus } from '../src/events/bus.ts';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const kv = () => { const m = new Map<string, string>(); return { getAppSetting: (k: string) => m.get(k), setAppSetting: (k: string, v: string) => { m.set(k, v); } }; };
const today = { kind: 'today' as const, generatedAt: '2026-11-29T01:00:00.000Z', data: { date: '2026-11-29' } };
const dev = (id = 'd1') => ({ id, name: 'Pixel', tokenHash: 'h', fcmToken: null, notify: true, pairedAt: '2026-11-29T00:00:00.000Z' });

describe('CompanionStore', () => {
  it('round-trips envelopes and survives a restart', () => {
    const repo = kv(); const s = new CompanionStore(repo);
    s.putEnvelope(today);
    expect(s.state().today).toEqual(today);
    expect(new CompanionStore(repo).state().today).toEqual(today);
  });
  it('pairing stores the hash, expires after 5 min, and addDevice clears it', () => {
    let t = 1_000_000; const s = new CompanionStore(kv(), () => t);
    s.setPairing('ABCD2345');
    expect(s.state().pairing?.codeHash).toBe(sha('ABCD2345'));
    t += 5 * 60_000 + 1;
    expect(s.state().pairing).toBeNull();
    t = 1_000_000; s.setPairing('ABCD2345'); s.addDevice(dev());
    expect(s.state().pairing).toBeNull();
    expect(s.state().devices).toHaveLength(1);
  });
  it('rejects malformed codes with a 400', () => {
    const s = new CompanionStore(kv());
    try { s.setPairing('abc'); expect.fail(); } catch (e) { expect((e as AppError).status).toBe(400); }
  });
  it('removeDevice, updateDevice, devices(), persistence and emit', () => {
    const repo = kv(); const s = new CompanionStore(repo); const fn = vi.fn(); s.subscribe(fn);
    expect(s.removeDevice('nope')).toBe(false); expect(fn).not.toHaveBeenCalled();
    s.addDevice(dev()); s.updateDevice('d1', { fcmToken: 'tok', notify: false });
    expect(s.devices()).toEqual([{ id: 'd1', name: 'Pixel', pairedAt: '2026-11-29T00:00:00.000Z', notify: false, hasPush: true }]);
    expect(new CompanionStore(repo).state().devices[0]!.fcmToken).toBe('tok');
    expect(s.removeDevice('d1')).toBe(true); expect(fn).toHaveBeenCalledTimes(3);
  });
});

describe('companion HTTP', () => {
  const setup = async () => {
    const store = new CompanionStore(kv());
    const app = Fastify(); app.setErrorHandler((e: any, _q, r) => r.code(e.status ?? e.statusCode ?? 500).send({ error: e.message }));
    registerCompanionRoutes(app, { companion: store }); await app.ready();
    return { app, store };
  };
  const put = (app: any, url: string, payload: unknown) => app.inject({ method: 'PUT', url, payload });
  it('accepts a valid envelope with 204', async () => {
    const { app, store } = await setup();
    expect((await put(app, '/api/companion/today', today)).statusCode).toBe(204);
    expect(store.state().today).toEqual(today);
  });
  it('rejects bad kind / envelope / oversize and leaves state unchanged', async () => {
    const { app, store } = await setup();
    expect((await put(app, '/api/companion/foo', today)).statusCode).toBe(400);
    expect((await put(app, '/api/companion/today', { ...today, generatedAt: 'x' })).statusCode).toBe(400);
    const big = { ...today, data: { pad: 'x'.repeat(300 * 1024) } };
    expect([400, 413]).toContain((await put(app, '/api/companion/today', big)).statusCode);
    expect(store.state().today).toBeUndefined();
  });
  it('pairing and devices routes', async () => {
    const { app, store } = await setup();
    expect((await put(app, '/api/companion/pairing', { code: 'abc' })).statusCode).toBe(400);
    expect((await put(app, '/api/companion/pairing', { code: 'ABCD2345' })).statusCode).toBe(204);
    expect(store.state().pairing).not.toBeNull();
    store.addDevice(dev());
    const list = await app.inject({ method: 'GET', url: '/api/companion/devices' });
    expect(list.json()).toEqual([{ id: 'd1', name: 'Pixel', pairedAt: '2026-11-29T00:00:00.000Z', notify: true, hasPush: false }]);
    expect((await app.inject({ method: 'DELETE', url: '/api/companion/devices/unknown' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: '/api/companion/devices/d1' })).statusCode).toBe(204);
  });
});

describe('companion bridge', () => {
  function fakeSocket(): RelaySocket & { emitOpen(): void; sent: string[] } {
    let onOpen = () => {};
    return { sent: [] as string[], send(d) { (this as any).sent.push(d); }, close() {}, onMessage() {}, onOpen(fn) { onOpen = fn; }, onClose() {}, emitOpen() { onOpen(); } };
  }
  const bus = new EventBus({ insertEvent: () => 1, eventsSince: () => [], lastSeq: () => 0 } as any);
  const repo = { listSessions: () => [], listProjects: () => [], listGroups: () => [] } as any;
  const broker = { pending: () => [] } as any;
  it('puts companion in sync and sends one frame per change while connected', () => {
    const store = new CompanionStore(kv()); const sock = fakeSocket();
    const c = new BridgeClient({ cfg: { relayUrl: 'wss://x', bridgeSecret: 's' }, bus, connect: () => sock, onCmd: () => {}, schedule: () => {},
      sync: () => buildBridgeSync(repo, broker, store), companion: store });
    store.putEnvelope(today); // not connected: nothing sent
    c.start(); sock.emitOpen();
    const sync = JSON.parse(sock.sent.find((s) => JSON.parse(s).t === 'sync')!);
    expect(sync.companion.devices).toEqual([]);
    sock.sent.length = 0;
    store.putEnvelope(today);
    expect(sock.sent.map((s) => JSON.parse(s)).filter((m) => m.t === 'companion')).toHaveLength(1);
    sock.emitOpen(); sock.sent.length = 0; store.putEnvelope(today); // re-open must not double-subscribe
    expect(sock.sent.filter((s) => JSON.parse(s).t === 'companion')).toHaveLength(1);
    c.stop(); sock.sent.length = 0; store.putEnvelope(today);
    expect(sock.sent).toHaveLength(0);
  });
  it('dispatches companionDevice ops to the store', async () => {
    const companion = { addDevice: vi.fn(), updateDevice: vi.fn() };
    const d = makeDispatcher({ sessions: {} as any, broker: {} as any, repo: {} as any, reply: vi.fn(), companion });
    await d({ t: 'companionDevice', op: 'paired', device: dev() });
    expect(companion.addDevice).toHaveBeenCalledWith(dev());
    await d({ t: 'companionDevice', op: 'update', id: 'd1', notify: true });
    expect(companion.updateDevice).toHaveBeenCalledWith('d1', { fcmToken: undefined, notify: true });
  });
});
