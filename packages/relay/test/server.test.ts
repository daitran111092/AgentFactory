import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { WebSocket } from 'ws';
import { buildRelay } from '../src/server.ts';
import { loadRelayConfig } from '../src/config.ts';

let app: FastifyInstance; let base: string;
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
const ev = (body: any, seq: number) => ({ ...body, seq, at: '2026-10-03T00:00:00.000Z' });

beforeEach(async () => {
  process.env.RELAY_TEST_TOKEN = 'ptok';
  app = await buildRelay(loadRelayConfig({ RELAY_BRIDGE_SECRET: 'bsec' }));
  await app.listen({ host: '127.0.0.1', port: 0 });
  base = `ws://127.0.0.1:${(app.server.address() as any).port}`;
});
afterEach(async () => { delete process.env.RELAY_TEST_TOKEN; await app.close(); });

describe('relay server', () => {
  it('serves an empty Digital Asset Links list when no TWA app is configured', async () => {
    const r = await app.inject({ method: 'GET', url: '/.well-known/assetlinks.json' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual([]);
  });
  it('serves Digital Asset Links for the configured app so it opens the UI as a Trusted Web Activity', async () => {
    const sha = Array.from({ length: 32 }, () => 'AB').join(':');
    const twa = await buildRelay(loadRelayConfig({ RELAY_BRIDGE_SECRET: 'bsec', RELAY_TWA_PACKAGE: 'com.example.companion', RELAY_TWA_SHA256: sha }));
    try {
      const r = await twa.inject({ method: 'GET', url: '/.well-known/assetlinks.json' });
      expect(r.headers['content-type']).toMatch(/application\/json/);
      const [stmt] = r.json();
      expect(stmt.relation).toEqual(['delegate_permission/common.handle_all_urls']);
      expect(stmt.target).toEqual({ namespace: 'android_app', package_name: 'com.example.companion', sha256_cert_fingerprints: [sha] });
    } finally { await twa.close(); }
  });
  it('rejects a bridge with a wrong secret', async () => {
    await expect(open('/bridge?secret=wrong')).rejects.toBeTruthy();
  });
  it('rejects a phone without a valid access token', async () => {
    await expect(open('/ws?access_token=bad')).rejects.toBeTruthy();
  });
  it('prefers the CF Access header over the PWA access_token query (the daemon token)', async () => {
    const phone = await open('/ws?access_token=daemon-token', { 'cf-access-jwt-assertion': 'ptok' });
    expect((await next(phone)).t).toBe('snapshot');
    phone.close();
  });
  it('relays a bridge event to a connected phone and acks the bridge', async () => {
    const bridge = await open('/bridge?secret=bsec');
    bridge.send(JSON.stringify({ t: 'hello', lastSeq: 0 }));
    const phone = await open('/ws?access_token=ptok');
    expect((await next(phone)).t).toBe('snapshot');
    bridge.send(JSON.stringify({ t: 'event', event: ev({ t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'hi' }, 1) }));
    expect(await next(bridge)).toEqual({ t: 'ack', seq: 1 });
    const got = await next(phone);
    expect(got.t).toBe('event'); expect(got.event.text).toBe('hi');
    bridge.close(); phone.close();
  });
  it('forwards created and reqId errors from the bridge to phones', async () => {
    const bridge = await open('/bridge?secret=bsec');
    const phone = await open('/ws?access_token=ptok');
    await next(phone); // snapshot
    bridge.send(JSON.stringify({ t: 'created', reqId: 'new:1', sessionId: 's9' }));
    expect(await next(phone)).toEqual({ t: 'created', reqId: 'new:1', sessionId: 's9' });
    bridge.send(JSON.stringify({ t: 'error', message: 'empty prompt', reqId: 'new:2' }));
    expect(await next(phone)).toEqual({ t: 'error', message: 'empty prompt', reqId: 'new:2' });
    bridge.close(); phone.close();
  });
  it('groups.updated replaces that project\'s groups in later snapshots', async () => {
    const bridge = await open('/bridge?secret=bsec');
    bridge.send(JSON.stringify({ t: 'sync', sessions: [], interactions: [], projects: [{ id: 'p1', name: 'P' }, { id: 'p2', name: 'Q' }],
      groups: [{ id: 'g1', projectId: 'p1', name: 'old', createdAt: '' }, { id: 'g2', projectId: 'p2', name: 'keep', createdAt: '' }] }));
    bridge.send(JSON.stringify({ t: 'event', event: ev({ t: 'groups.updated', projectId: 'p1', groups: [{ id: 'g3', projectId: 'p1', name: 'new', createdAt: '' }] }, 1) }));
    expect(await next(bridge)).toEqual({ t: 'ack', seq: 1 });
    const phone = await open('/ws?access_token=ptok');
    const snap = await next(phone);
    expect(snap.groups.map((g: any) => g.id).sort()).toEqual(['g2', 'g3']);
    bridge.close(); phone.close();
  });
  it('rejects a phone command when no bridge is connected', async () => {
    const phone = await open('/ws?access_token=ptok');
    await next(phone); // snapshot
    phone.send(JSON.stringify({ t: 'sendMessage', sessionId: 's1', text: 'go' }));
    expect(await next(phone)).toEqual({ t: 'error', message: 'Mac offline' });
    phone.close();
  });
  it('forwards a phone command to the bridge when connected', async () => {
    const bridge = await open('/bridge?secret=bsec'); bridge.send(JSON.stringify({ t: 'hello', lastSeq: 0 }));
    const phone = await open('/ws?access_token=ptok'); await next(phone);
    phone.send(JSON.stringify({ t: 'sendMessage', sessionId: 's1', text: 'go' }));
    expect(await next(bridge)).toEqual({ t: 'cmd', cmd: { t: 'sendMessage', sessionId: 's1', text: 'go' } });
    bridge.close(); phone.close();
  });
  it('forwards history beforeSeq and hasMore to phones', async () => {
    const bridge = await open('/bridge?secret=bsec'); bridge.send(JSON.stringify({ t: 'hello', lastSeq: 0 }));
    const phone = await open('/ws?access_token=ptok'); await next(phone);
    bridge.send(JSON.stringify({ t: 'history', reqId: 'r', sessionId: 's1', events: [], beforeSeq: 7, hasMore: true }));
    expect(await next(phone)).toEqual({ t: 'history', reqId: 'r', sessionId: 's1', events: [], beforeSeq: 7, hasMore: true });
    bridge.close(); phone.close();
  });
  it('sync re-snapshots phones', async () => {
    const bridge = await open('/bridge?secret=bsec'); bridge.send(JSON.stringify({ t: 'hello', lastSeq: 0 }));
    const phone = await open('/ws?access_token=ptok'); await next(phone);
    bridge.send(JSON.stringify({ t: 'sync', sessions: [{ id: 's9', title: 'X' }], interactions: [], projects: [{ id: 'p', name: 'P' }], groups: [] }));
    const snap = await next(phone);
    expect(snap.t).toBe('snapshot'); expect(snap.sessions.map((s: any) => s.id)).toEqual(['s9']);
    expect(snap.projects).toEqual([{ id: 'p', name: 'P' }]); expect(snap.bridgeOnline).toBe(true);
    bridge.close(); phone.close();
  });
  it('survives malformed frames and still relays a valid event', async () => {
    const bridge = await open('/bridge?secret=bsec'); bridge.send(JSON.stringify({ t: 'hello', lastSeq: 0 }));
    const phone = await open('/ws?access_token=ptok'); await next(phone);
    for (const bad of ['null', '42', '"x"', '{}', 'not json', '{"t":"event"}', '{"t":"event","event":{}}']) bridge.send(bad);
    for (const bad of ['null', '42', '{}']) phone.send(bad);
    bridge.send(JSON.stringify({ t: 'event', event: ev({ t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'ok' }, 1) }));
    expect(await next(bridge)).toEqual({ t: 'ack', seq: 1 });
    expect((await next(phone)).event.text).toBe('ok');
    bridge.close(); phone.close();
  });
});
