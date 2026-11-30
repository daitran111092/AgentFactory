import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import type { BridgeToRelay, CompanionState, RelayCmd, RelayToBridge, RelayToPhone } from '@af/shared';
import type { RelayConfig } from './config.ts';
import { RelayView } from './view.ts';
import { checkBridgeSecret, makeAccessVerifier } from './auth.ts';
import { registerMobile } from './mobile.ts';
import { AgentPusher, makeFcmSend } from './push.ts';

type StateListener = (s: CompanionState, live: boolean) => void;
const isCompanionState = (x: unknown): x is CompanionState =>
  !!x && typeof x === 'object' && Array.isArray((x as any).devices);

export async function buildRelay(cfg: RelayConfig): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(websocket);
  const view = new RelayView();
  const verifyAccess = makeAccessVerifier(cfg);
  const phones = new Set<WebSocket>();
  let bridge: WebSocket | null = null;

  const send = (ws: WebSocket, m: RelayToPhone | RelayToBridge) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); };
  const broadcast = (m: RelayToPhone) => { for (const p of phones) send(p, m); };

  // Companion state listeners: /mobile (registered first, so it reconciles the state) then e.g. the FCM pusher.
  const stateListeners: StateListener[] = [];
  const onState = (fn: StateListener) => { stateListeners.push(fn); };
  const emitState = (s: CompanionState, live: boolean) => {
    for (const fn of stateListeners) { try { fn(s, live); } catch (err) { console.error('relay: companion listener failed', err); } }
  };
  app.decorate('companionOnState', onState);
  const mobile = registerMobile(app, {
    view,
    sendToBridge: (cmd) => { if (!bridge || bridge.readyState !== bridge.OPEN) return false; send(bridge, { t: 'cmd', cmd }); return true; },
    bridgeOnline: () => bridge !== null,
    onState,
  });

  if (cfg.fcmServiceAccount) {
    const pusher = new AgentPusher(makeFcmSend(cfg.fcmServiceAccount));
    onState((s, live) => pusher.onState(s, live));
  } else console.log('[push] FCM disabled');

  // mobile.<domain> sits behind a Cloudflare Access *Bypass*: there, only /mobile/* (device-token auth) may exist.
  // onRequest also runs for WebSocket upgrades (@fastify/websocket routes them through Fastify), so /bridge and /ws are covered.
  app.addHook('onRequest', async (req, reply) => {
    const host = typeof req.headers.host === 'string' ? req.headers.host.toLowerCase() : '';
    if (host.startsWith('mobile.') && !req.url.startsWith('/mobile/')) return reply.code(404).send({ error: 'Not found' });
  });

  app.get('/healthz', async () => ({ ok: true }));

  // Lets a companion Android app open this UI as a Trusted Web Activity (full screen, no URL bar).
  // Set RELAY_TWA_PACKAGE + RELAY_TWA_SHA256 (the app's release signing key); Cloudflare Access must bypass this path.
  app.get('/.well-known/assetlinks.json', async () => cfg.twa ? [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: cfg.twa.packageName, sha256_cert_fingerprints: cfg.twa.sha256 },
  }] : []);

  // Auth runs before the WS upgrade: a failing client gets HTTP 401 and is never registered.
  app.get('/bridge', {
    websocket: true,
    preValidation: async (req, reply) => {
      const secret = (req.query as any)?.secret;
      if (!checkBridgeSecret(typeof secret === 'string' ? secret : undefined, cfg.bridgeSecret)) return reply.code(401).send({ error: 'unauthorized' });
    },
  }, (socket) => {
    bridge = socket; broadcast({ t: 'bridge', online: true }); mobile.bridgeChanged(true);
    socket.on('message', (raw) => {
      try {
        const m = JSON.parse(String(raw)) as BridgeToRelay;
        if (!m || typeof m !== 'object' || typeof (m as any).t !== 'string') return;
        if (m.t === 'event') {
          const e = (m as any).event;
          if (!e || typeof e !== 'object' || typeof e.seq !== 'number') return;
          if (view.apply(m.event)) broadcast({ t: 'event', event: m.event });
          send(socket, { t: 'ack', seq: m.event.seq });
        } else if (m.t === 'sync') {
          if (!Array.isArray(m.sessions) || !Array.isArray(m.interactions)) return;
          const companion = isCompanionState(m.companion) ? m.companion : undefined;
          view.replaceAll({ sessions: m.sessions, interactions: m.interactions, projects: Array.isArray(m.projects) ? m.projects : [], groups: Array.isArray(m.groups) ? m.groups : [],
            ...(companion ? { companion } : {}) });
          broadcast({ t: 'snapshot', ...view.snapshot(), bridgeOnline: true });
          if (companion) emitState(companion, false);
        } else if (m.t === 'companion') {
          if (!isCompanionState(m.state)) return;
          view.setCompanion(m.state);
          emitState(m.state, true);
        } else if (m.t === 'history') {
          broadcast({ t: 'history', reqId: m.reqId, sessionId: m.sessionId, events: m.events,
            ...(m.beforeSeq !== undefined ? { beforeSeq: m.beforeSeq } : {}), ...(m.hasMore !== undefined ? { hasMore: m.hasMore } : {}) });
        } else if (m.t === 'created') {
          if (typeof m.reqId === 'string' && typeof m.sessionId === 'string') broadcast({ t: 'created', reqId: m.reqId, sessionId: m.sessionId });
        } else if (m.t === 'error') {
          // Only answers to a phone request (reqId) are worth showing; the phone that asked matches it.
          if (typeof m.reqId === 'string') broadcast({ t: 'error', message: String(m.message ?? ''), reqId: m.reqId });
        }
      } catch (err) { console.error('relay: bad bridge frame', err); }
    });
    socket.on('close', () => { if (bridge === socket) { bridge = null; broadcast({ t: 'bridge', online: false }); mobile.bridgeChanged(false); } });
  });

  app.get('/ws', {
    websocket: true,
    preValidation: async (req, reply) => {
      // Behind Cloudflare Access the header carries the real JWT; the PWA's ?access_token= is the
      // daemon token, so the query is only a fallback (local/test mode without Access).
      const q = req.query as any;
      const header = req.headers['cf-access-jwt-assertion'];
      const token = typeof header === 'string' && header ? header : (typeof q?.access_token === 'string' ? q.access_token : undefined);
      if (!(await verifyAccess(token))) return reply.code(401).send({ error: 'unauthorized' });
    },
  }, (socket) => {
    phones.add(socket);
    // Defer one macrotask so the client's 'open' handler runs before the first frame is delivered.
    setImmediate(() => send(socket, { t: 'snapshot', ...view.snapshot(), bridgeOnline: bridge !== null }));
    socket.on('message', (raw) => {
      try {
        const cmd = JSON.parse(String(raw)) as RelayCmd;
        if (!cmd || typeof cmd !== 'object' || typeof (cmd as any).t !== 'string') return;
        // Device pairing/updates only come from /mobile (device-token auth); the phone PWA may never send them.
        if (cmd.t === 'companionDevice') return;
        if (!bridge) { send(socket, { t: 'error', message: 'Mac offline', reqId: (cmd as any).reqId }); return; }
        send(bridge, { t: 'cmd', cmd });
      } catch (err) { console.error('relay: bad phone frame', err); }
    });
    socket.on('close', () => phones.delete(socket));
  });

  if (cfg.uiDir) {
    const fastifyStatic = (await import('@fastify/static')).default;
    await app.register(fastifyStatic, { root: cfg.uiDir, wildcard: false });
    app.setNotFoundHandler((r, reply) => (r.method === 'GET' && !r.url.startsWith('/ws') && !r.url.startsWith('/bridge') && !r.url.startsWith('/mobile'))
      ? reply.sendFile('index.html') : reply.code(404).send({ error: 'Not found' }));
  }
  return app;
}
