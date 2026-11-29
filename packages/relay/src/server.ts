import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import type { BridgeToRelay, RelayCmd, RelayToBridge, RelayToPhone } from '@af/shared';
import type { RelayConfig } from './config.ts';
import { RelayView } from './view.ts';
import { checkBridgeSecret, makeAccessVerifier } from './auth.ts';

export async function buildRelay(cfg: RelayConfig): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(websocket);
  const view = new RelayView();
  const verifyAccess = makeAccessVerifier(cfg);
  const phones = new Set<WebSocket>();
  let bridge: WebSocket | null = null;

  const send = (ws: WebSocket, m: RelayToPhone | RelayToBridge) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); };
  const broadcast = (m: RelayToPhone) => { for (const p of phones) send(p, m); };

  app.get('/healthz', async () => ({ ok: true }));

  // Auth runs before the WS upgrade: a failing client gets HTTP 401 and is never registered.
  app.get('/bridge', {
    websocket: true,
    preValidation: async (req, reply) => {
      const secret = (req.query as any)?.secret;
      if (!checkBridgeSecret(typeof secret === 'string' ? secret : undefined, cfg.bridgeSecret)) return reply.code(401).send({ error: 'unauthorized' });
    },
  }, (socket) => {
    bridge = socket; broadcast({ t: 'bridge', online: true });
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
          view.replaceAll({ sessions: m.sessions, interactions: m.interactions, projects: Array.isArray(m.projects) ? m.projects : [], groups: Array.isArray(m.groups) ? m.groups : [] });
          broadcast({ t: 'snapshot', ...view.snapshot(), bridgeOnline: true });
        } else if (m.t === 'history') {
          broadcast({ t: 'history', reqId: m.reqId, sessionId: m.sessionId, events: m.events,
            ...(m.beforeSeq !== undefined ? { beforeSeq: m.beforeSeq } : {}), ...(m.hasMore !== undefined ? { hasMore: m.hasMore } : {}) });
        }
      } catch (err) { console.error('relay: bad bridge frame', err); }
    });
    socket.on('close', () => { if (bridge === socket) { bridge = null; broadcast({ t: 'bridge', online: false }); } });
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
        if (!bridge) { send(socket, { t: 'error', message: 'Mac offline', reqId: (cmd as any).reqId }); return; }
        send(bridge, { t: 'cmd', cmd });
      } catch (err) { console.error('relay: bad phone frame', err); }
    });
    socket.on('close', () => phones.delete(socket));
  });

  if (cfg.uiDir) {
    const fastifyStatic = (await import('@fastify/static')).default;
    await app.register(fastifyStatic, { root: cfg.uiDir, wildcard: false });
    app.setNotFoundHandler((r, reply) => (r.method === 'GET' && !r.url.startsWith('/ws') && !r.url.startsWith('/bridge'))
      ? reply.sendFile('index.html') : reply.code(404).send({ error: 'Not found' }));
  }
  return app;
}
