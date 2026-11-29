import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { WebSocket } from 'ws';
import { buildRelay } from '../src/server.ts';
import { loadRelayConfig } from '../src/config.ts';
import { hashToken } from '../src/mobile.ts';

let app: FastifyInstance; let base: string; let http: string;
const queues = new WeakMap<WebSocket, { frames: any[]; waiters: ((f: any) => void)[] }>();
const open = (path: string, headers?: Record<string, string>) => new Promise<WebSocket>((res, rej) => {
  const ws = new WebSocket(base + path, { headers });
  const q = { frames: [] as any[], waiters: [] as ((f: any) => void)[] };
  queues.set(ws, q);
  ws.on('message', (d) => {
    const f = JSON.parse(String(d));
    const w = q.waiters.shift();
    if (w) w(f); else q.frames.push(f);
  });
  ws.once('open', () => res(ws)); ws.once('error', rej);
});
const next = (ws: WebSocket) => new Promise<any>((res) => {
  const q = queues.get(ws)!;
  if (q.frames.length) res(q.frames.shift()); else q.waiters.push(res);
});
/** Resolves with the next frame, or 'timeout' when nothing arrives within ms. */
const nextOr = (ws: WebSocket, ms: number) => Promise.race([next(ws), new Promise((r) => setTimeout(() => r('timeout'), ms))]);
/** HTTP status of a rejected WS upgrade, or 101 when it opens (the socket is then closed). */
const upgradeStatus = (path: string, headers?: Record<string, string>) => new Promise<number>((res, rej) => {
  const ws = new WebSocket(base + path, { headers });
  ws.once('unexpected-response', (_req, r) => { res(r.statusCode ?? 0); r.resume(); ws.terminate(); });
  ws.once('open', () => { res(101); ws.close(); });
  ws.once('error', (e) => rej(e));
});
const closeCode = (ws: WebSocket) => new Promise<number>((res) => ws.once('close', (code) => res(code)));

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const inFiveMin = () => new Date(Date.now() + 5 * 60_000).toISOString();
const companion = (over: any = {}) => ({ devices: [], pairing: null, ...over });
const sync = (comp: any) => ({ t: 'sync', sessions: [], interactions: [], projects: [], groups: [], companion: comp });
const env = (kind: string, generatedAt: string) => ({ kind, generatedAt, data: {} });

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(http + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const put = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(http + path, { method: 'PUT', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

/** Bridge online with a live pairing for `code`; returns the bridge socket. */
async function bridgeWithPairing(code: string, expiresAt = inFiveMin(), extra: any = {}) {
  const bridge = await open('/bridge?secret=bsec');
  bridge.send(JSON.stringify(sync(companion({ pairing: { codeHash: sha(code), expiresAt }, ...extra }))));
  await new Promise((r) => setTimeout(r, 30));
  return bridge;
}
/** Pairs a device; returns the bridge, token and the paired device the bridge received. */
async function paired(extra: any = {}) {
  const bridge = await bridgeWithPairing('ABCD2345', inFiveMin(), extra);
  const r = await post('/mobile/pair', { code: 'ABCD2345', deviceName: 'Pixel' });
  expect(r.status).toBe(200);
  const { deviceId, token } = await r.json() as any;
  const cmd = await next(bridge);
  return { bridge, token, deviceId, device: cmd.cmd.device };
}

beforeEach(async () => {
  process.env.RELAY_TEST_TOKEN = 'ptok';
  app = await buildRelay(loadRelayConfig({ RELAY_BRIDGE_SECRET: 'bsec' }));
  await app.listen({ host: '127.0.0.1', port: 0 });
  const port = (app.server.address() as any).port;
  base = `ws://127.0.0.1:${port}`; http = `http://127.0.0.1:${port}`;
});
afterEach(async () => { delete process.env.RELAY_TEST_TOKEN; await app.close(); });

describe('relay /mobile', () => {
  it('pairs a device: token returned, bridge told, token opens /mobile/ws', async () => {
    const bridge = await bridgeWithPairing('ABCD2345');
    const r = await post('/mobile/pair', { code: ' abcd2345 ', deviceName: 'Pixel 9' });
    expect(r.status).toBe(200);
    const body = await r.json() as any;
    expect(typeof body.token).toBe('string'); expect(typeof body.deviceId).toBe('string');
    expect(Buffer.from(body.token, 'base64url').length).toBe(32);
    const cmd = await next(bridge);
    expect(cmd.t).toBe('cmd'); expect(cmd.cmd.t).toBe('companionDevice'); expect(cmd.cmd.op).toBe('paired');
    expect(cmd.cmd.device).toMatchObject({ id: body.deviceId, name: 'Pixel 9', tokenHash: hashToken(body.token), fcmToken: null, notify: false });
    expect(JSON.stringify(cmd)).not.toContain(body.token);
    const m = await open('/mobile/ws', { authorization: `Bearer ${body.token}` });
    const st = await next(m);
    expect(st).toMatchObject({ t: 'state', bridgeOnline: true, synced: true });
    m.close(); bridge.close();
  });

  it('a pairing code is single-use', async () => {
    const { bridge } = await paired();
    const again = await post('/mobile/pair', { code: 'ABCD2345', deviceName: 'Other' });
    expect(again.status).toBe(401);
    bridge.close();
  });

  it('a code stays used even if a stale companion frame still carries its pairing', async () => {
    const { bridge, device } = await paired();
    bridge.send(JSON.stringify({ t: 'companion', state: companion({ devices: [device], pairing: { codeHash: sha('ABCD2345'), expiresAt: inFiveMin() } }) }));
    await new Promise((r) => setTimeout(r, 30));
    expect((await post('/mobile/pair', { code: 'ABCD2345', deviceName: 'Other' })).status).toBe(401);
    bridge.close();
  });

  it('rejects an expired pairing and a wrong code with 401', async () => {
    const bridge = await bridgeWithPairing('EXPD2345', new Date(Date.now() - 1000).toISOString());
    expect((await post('/mobile/pair', { code: 'EXPD2345', deviceName: 'P' })).status).toBe(401);
    bridge.send(JSON.stringify({ t: 'companion', state: companion({ pairing: { codeHash: sha('GOOD2345'), expiresAt: inFiveMin() } }) }));
    await new Promise((r) => setTimeout(r, 30));
    expect((await post('/mobile/pair', { code: 'BAAD2345', deviceName: 'P' })).status).toBe(401);
    expect(await nextOr(bridge, 100)).toBe('timeout');
    bridge.close();
  });

  it('pair is 503 when the bridge is offline', async () => {
    const bridge = await bridgeWithPairing('ABCD2345');
    const c = closeCode(bridge); bridge.close(); await c;
    await new Promise((r) => setTimeout(r, 30));
    expect((await post('/mobile/pair', { code: 'ABCD2345', deviceName: 'P' })).status).toBe(503);
  });

  it('pair is 400 on a malformed body', async () => {
    const bridge = await bridgeWithPairing('ABCD2345');
    expect((await post('/mobile/pair', { code: 42, deviceName: 'P' })).status).toBe(400);
    expect((await post('/mobile/pair', { code: 'ABCD2345' })).status).toBe(400);
    expect((await post('/mobile/pair', null)).status).toBe(400);
    bridge.close();
  });

  it('truncates the device name to 64 chars', async () => {
    const bridge = await bridgeWithPairing('ABCD2345');
    await post('/mobile/pair', { code: 'ABCD2345', deviceName: 'x'.repeat(100) });
    expect((await next(bridge)).cmd.device.name).toBe('x'.repeat(64));
    bridge.close();
  });

  it('rejects /mobile/ws without a Bearer token or with an unknown one', async () => {
    await expect(open('/mobile/ws')).rejects.toBeTruthy();
    await expect(open('/mobile/ws', { authorization: 'Bearer nope' })).rejects.toBeTruthy();
  });

  it('closes /mobile/ws with 4401 when the device is gone from the companion state', async () => {
    const { bridge, token, device } = await paired();
    bridge.send(JSON.stringify({ t: 'companion', state: companion({ devices: [device] }) })); // daemon echo
    const m = await open('/mobile/ws', { authorization: `Bearer ${token}` });
    expect((await next(m)).t).toBe('state');
    const code = closeCode(m);
    bridge.send(JSON.stringify({ t: 'companion', state: companion({ devices: [] }) }));
    expect(await code).toBe(4401);
    bridge.close();
  });

  it('a stale frame sent before the daemon saw the pairing does not revoke the new device', async () => {
    const { bridge, token, device } = await paired();
    bridge.send(JSON.stringify({ t: 'companion', state: companion({ devices: [] }) })); // in flight before the paired cmd
    const m = await open('/mobile/ws', { authorization: `Bearer ${token}` });
    expect((await next(m)).t).toBe('state');
    bridge.send(JSON.stringify({ t: 'companion', state: companion({ devices: [device] }) }));
    expect(await nextOr(m, 100)).toBe('timeout');
    m.close(); bridge.close();
  });

  it('never forwards a companionDevice command from the phone /ws to the bridge', async () => {
    const bridge = await open('/bridge?secret=bsec'); bridge.send(JSON.stringify({ t: 'hello', lastSeq: 0 }));
    const phone = await open('/ws?access_token=ptok'); await next(phone);
    phone.send(JSON.stringify({ t: 'companionDevice', op: 'update', id: 'x', notify: true }));
    phone.send(JSON.stringify({ t: 'companionDevice', op: 'paired', device: { id: 'x', name: 'n', tokenHash: 'h', fcmToken: null, notify: false, pairedAt: '' } }));
    expect(await nextOr(bridge, 100)).toBe('timeout');
    bridge.close(); phone.close();
  });

  it('streams a companion envelope whose generatedAt changed, and bridge up/down', async () => {
    const { bridge, token, device } = await paired({ today: env('today', '2026-11-29T08:00:00.000Z') });
    const m = await open('/mobile/ws', { authorization: `Bearer ${token}` });
    const st = await next(m);
    expect(st.today.generatedAt).toBe('2026-11-29T08:00:00.000Z');
    // Same today + a new tray → only tray is sent.
    bridge.send(JSON.stringify({ t: 'companion', state: companion({ devices: [device], today: env('today', '2026-11-29T08:00:00.000Z'), tray: env('tray', '2026-11-29T08:01:00.000Z') }) }));
    expect(await next(m)).toMatchObject({ t: 'companion', kind: 'tray', envelope: { generatedAt: '2026-11-29T08:01:00.000Z' } });
    bridge.send(JSON.stringify({ t: 'companion', state: companion({ devices: [device], today: env('today', '2026-11-29T09:00:00.000Z'), tray: env('tray', '2026-11-29T08:01:00.000Z') }) }));
    expect(await next(m)).toMatchObject({ t: 'companion', kind: 'today', envelope: { generatedAt: '2026-11-29T09:00:00.000Z' } });
    bridge.close();
    expect(await next(m)).toEqual({ t: 'bridge', online: false });
    const b2 = await open('/bridge?secret=bsec');
    expect(await next(m)).toEqual({ t: 'bridge', online: true });
    m.close(); b2.close();
  });

  it('PUT /mobile/device forwards an update for the bearer device', async () => {
    const { bridge, token, deviceId } = await paired();
    const r = await put('/mobile/device', { fcmToken: 'fcm-1', notify: true }, { authorization: `Bearer ${token}` });
    expect(r.status).toBe(204);
    expect(await next(bridge)).toEqual({ t: 'cmd', cmd: { t: 'companionDevice', op: 'update', id: deviceId, fcmToken: 'fcm-1', notify: true } });
    expect((await put('/mobile/device', { notify: true }, { authorization: 'Bearer nope' })).status).toBe(401);
    expect((await put('/mobile/device', { notify: true })).status).toBe(401);
    expect((await put('/mobile/device', { notify: 'yes' }, { authorization: `Bearer ${token}` })).status).toBe(400);
    const c = closeCode(bridge); bridge.close(); await c;
    await new Promise((r) => setTimeout(r, 30));
    expect((await put('/mobile/device', { notify: false }, { authorization: `Bearer ${token}` })).status).toBe(503);
  });

  it('onState listeners get live=true for companion frames and live=false for sync', async () => {
    const seen: boolean[] = [];
    (app as any).companionOnState((_s: any, live: boolean) => seen.push(live));
    const bridge = await open('/bridge?secret=bsec');
    bridge.send(JSON.stringify(sync(companion())));
    bridge.send(JSON.stringify({ t: 'companion', state: companion() }));
    await new Promise((r) => setTimeout(r, 50));
    expect(seen).toEqual([false, true]);
    bridge.close();
  });

  it('no companion state yet: /mobile/ws and PUT /mobile/device answer 503, not 401', async () => {
    expect(await upgradeStatus('/mobile/ws', { authorization: 'Bearer anything' })).toBe(503);
    expect((await put('/mobile/device', { notify: true }, { authorization: 'Bearer anything' })).status).toBe(503);
    // Bridge online but its sync carries no companion state → still not ready.
    const bridge = await open('/bridge?secret=bsec');
    bridge.send(JSON.stringify({ t: 'sync', sessions: [], interactions: [], projects: [], groups: [] }));
    await new Promise((r) => setTimeout(r, 30));
    expect(await upgradeStatus('/mobile/ws', { authorization: 'Bearer anything' })).toBe(503);
    expect((await put('/mobile/device', { notify: true }, { authorization: 'Bearer anything' })).status).toBe(503);
    expect((await post('/mobile/pair', { code: 'ABCD2345', deviceName: 'P' })).status).toBe(503);
    bridge.close();
  });

  it('after a sync containing the device, the same token works (and unknown tokens are 401)', async () => {
    const token = 'tok-known';
    const device = { id: 'd1', name: 'P', tokenHash: hashToken(token), fcmToken: null, notify: false, pairedAt: '2026-11-29T00:00:00.000Z' };
    expect(await upgradeStatus('/mobile/ws', { authorization: `Bearer ${token}` })).toBe(503);
    const bridge = await open('/bridge?secret=bsec');
    bridge.send(JSON.stringify(sync(companion({ devices: [device] }))));
    await new Promise((r) => setTimeout(r, 30));
    expect(await upgradeStatus('/mobile/ws', { authorization: `Bearer ${token}` })).toBe(101);
    expect(await upgradeStatus('/mobile/ws', { authorization: 'Bearer nope' })).toBe(401);
    expect((await put('/mobile/device', { notify: true }, { authorization: `Bearer ${token}` })).status).toBe(204);
    expect((await put('/mobile/device', { notify: true }, { authorization: 'Bearer nope' })).status).toBe(401);
    bridge.close();
  });
});

describe('mobile hostname exposes only /mobile/*', () => {
  // fetch() drops a custom Host header (forbidden header), so use node:http.
  const hreq = (method: string, path: string, host: string, body?: unknown) => new Promise<number>((res, rej) => {
    const r = request(http + path, { method, headers: { host, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) } }, (resp) => { resp.resume(); res(resp.statusCode ?? 0); });
    r.on('error', rej); r.end(body !== undefined ? JSON.stringify(body) : undefined);
  });
  const get = (path: string, host: string) => hreq('GET', path, host).then((status) => ({ status }));
  it('Host mobile.* → 404 outside /mobile/, WS upgrades for /bridge and /ws rejected', async () => {
    expect((await get('/', 'mobile.example.com')).status).toBe(404);
    expect((await get('/healthz', 'Mobile.Example.com:443')).status).toBe(404);
    expect((await get('/mobilex', 'mobile.example.com')).status).toBe(404);
    expect(await upgradeStatus('/bridge?secret=bsec', { host: 'mobile.example.com' })).toBe(404);
    expect(await upgradeStatus('/ws?access_token=ptok', { host: 'MOBILE.example.com:8443' })).toBe(404);
    // /mobile/* still reachable on that host.
    expect(await hreq('POST', '/mobile/pair', 'mobile.example.com', { code: 'ABCD2345', deviceName: 'P' })).toBe(503);
    expect(await upgradeStatus('/mobile/ws', { host: 'mobile.example.com', authorization: 'Bearer x' })).toBe(503);
  });
  it('other hosts are unchanged', async () => {
    expect((await get('/healthz', 'app.example.com')).status).toBe(200);
    expect(await upgradeStatus('/bridge?secret=bsec', { host: 'app.example.com' })).toBe(101);
    expect(await upgradeStatus('/ws?access_token=ptok', { host: 'app.example.com' })).toBe(101);
  });
});
