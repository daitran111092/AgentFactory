// /mobile/* — the Android companion app (Ignition Mobile). This hostname has NO Cloudflare Access
// (Bypass), so every route authenticates the device itself: a pairing code (single-use, expiring)
// buys a random device token; only its sha256 is stored or sent to the daemon. Never log tokens or codes.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import type { CompanionDevice, CompanionKind, CompanionState, RelayCmd, RelayToMobile } from '@af/shared';
import type { RelayView } from './view.ts';

export interface MobileCtx {
  view: RelayView;
  sendToBridge(cmd: RelayCmd): boolean;
  bridgeOnline(): boolean;
  /** live = true for a bridge `companion` frame, false when the state arrived inside `sync`. */
  onState(fn: (s: CompanionState, live: boolean) => void): void;
}
export interface MobileHandle { bridgeChanged(online: boolean): void }

/** WS close code for an unknown or revoked device token. */
export const CLOSE_REVOKED = 4401;
/** How long a just-paired device survives companion states that predate the daemon seeing it. */
const PENDING_GRACE_MS = 30_000;
const KINDS: CompanionKind[] = ['today', 'tray', 'agents'];
const BODY_LIMIT = 8192;

export function hashToken(token: string): string { return createHash('sha256').update(token).digest('hex'); }

/** Constant-time compare of two sha256 hex strings. */
function hashEq(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function bearer(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  if (typeof h !== 'string') return null;
  const m = /^Bearer\s+(\S+)$/.exec(h);
  return m ? m[1]! : null;
}

export function registerMobile(app: FastifyInstance, ctx: MobileCtx): MobileHandle {
  const { view } = ctx;
  const sockets = new Map<WebSocket, { tokenHash: string; sent: Partial<Record<CompanionKind, string>> }>();
  /** Devices paired here but not yet seen in a daemon state (by id). */
  const pending = new Map<string, { device: CompanionDevice; until: number }>();
  /** Pairing code hashes already consumed here; a stale daemon state may still carry one. */
  const usedCodes = new Set<string>();

  const deviceFor = (tokenHash: string): CompanionDevice | undefined => {
    let found: CompanionDevice | undefined;
    for (const d of view.companion?.devices ?? []) if (typeof d.tokenHash === 'string' && hashEq(d.tokenHash, tokenHash)) found = d;
    return found;
  };
  const authDevice = (req: FastifyRequest): CompanionDevice | undefined => {
    const t = bearer(req);
    return t ? deviceFor(hashToken(t)) : undefined;
  };

  const send = (ws: WebSocket, m: RelayToMobile) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); };

  ctx.onState((state) => {
    // Reconcile with what this relay already knows but the daemon may not have echoed yet.
    const now = Date.now();
    for (const [id, p] of pending) {
      if (state.devices.some((d) => d.id === id)) pending.delete(id);
      else if (now < p.until) state.devices.push(p.device);
      else pending.delete(id);
    }
    if (state.pairing && usedCodes.has(state.pairing.codeHash)) state.pairing = null;

    for (const [ws, s] of sockets) {
      if (!deviceFor(s.tokenHash)) { sockets.delete(ws); ws.close(CLOSE_REVOKED, 'revoked'); continue; }
      for (const kind of KINDS) {
        const env = state[kind];
        if (env && env.generatedAt !== s.sent[kind]) { s.sent[kind] = env.generatedAt; send(ws, { t: 'companion', kind, envelope: env }); }
      }
    }
  });

  app.post('/mobile/pair', { bodyLimit: BODY_LIMIT }, async (req, reply) => {
    const b = req.body as { code?: unknown; deviceName?: unknown } | null;
    if (!b || typeof b !== 'object' || typeof b.code !== 'string' || typeof b.deviceName !== 'string') return reply.code(400).send({ error: 'bad request' });
    if (!ctx.bridgeOnline()) return reply.code(503).send({ error: 'Mac offline' });
    // No companion state yet (first sync pending / old daemon): not ready, not "wrong code".
    if (!view.companion) return reply.code(503).send({ error: 'Mac not ready' });
    const comp = view.companion, p = comp?.pairing;
    const codeHash = hashToken(b.code.trim().toUpperCase());
    if (!comp || !p || typeof p.codeHash !== 'string' || usedCodes.has(p.codeHash)
      || !(Date.parse(p.expiresAt) > Date.now()) || !hashEq(p.codeHash, codeHash)) return reply.code(401).send({ error: 'unauthorized' });
    const token = randomBytes(32).toString('base64url');
    const device: CompanionDevice = { id: randomUUID(), name: b.deviceName.slice(0, 64), tokenHash: hashToken(token),
      fcmToken: null, notify: false, pairedAt: new Date().toISOString() };
    if (!ctx.sendToBridge({ t: 'companionDevice', op: 'paired', device })) return reply.code(503).send({ error: 'Mac offline' });
    // Single-use at once, and the token works before the daemon echoes the device back.
    usedCodes.add(p.codeHash);
    comp.pairing = null;
    comp.devices = [...comp.devices, device];
    pending.set(device.id, { device, until: Date.now() + PENDING_GRACE_MS });
    return reply.code(200).send({ deviceId: device.id, token });
  });

  app.put('/mobile/device', { bodyLimit: BODY_LIMIT }, async (req, reply) => {
    // Without companion state the relay can't tell a valid token from a revoked one: 503 (wait), never 401 (re-pair).
    if (!view.companion) return reply.code(503).send({ error: 'Mac not ready' });
    const device = authDevice(req);
    if (!device) return reply.code(401).send({ error: 'unauthorized' });
    const b = req.body as { fcmToken?: unknown; notify?: unknown } | null;
    if (!b || typeof b !== 'object') return reply.code(400).send({ error: 'bad request' });
    const fcmOk = b.fcmToken === undefined || b.fcmToken === null || (typeof b.fcmToken === 'string' && b.fcmToken.length <= 4096);
    const notifyOk = b.notify === undefined || typeof b.notify === 'boolean';
    if (!fcmOk || !notifyOk || (b.fcmToken === undefined && b.notify === undefined)) return reply.code(400).send({ error: 'bad request' });
    if (!ctx.bridgeOnline()) return reply.code(503).send({ error: 'Mac offline' });
    const cmd: RelayCmd = { t: 'companionDevice', op: 'update', id: device.id,
      ...(b.fcmToken !== undefined ? { fcmToken: b.fcmToken as string | null } : {}),
      ...(b.notify !== undefined ? { notify: b.notify as boolean } : {}) };
    if (!ctx.sendToBridge(cmd)) return reply.code(503).send({ error: 'Mac offline' });
    return reply.code(204).send();
  });

  // Auth runs before the WS upgrade: no companion state yet → 503; an unknown token → 401, never registered.
  app.get('/mobile/ws', {
    websocket: true,
    preValidation: async (req, reply) => {
      if (!view.companion) return reply.code(503).send({ error: 'Mac not ready' });
      if (!authDevice(req)) return reply.code(401).send({ error: 'unauthorized' });
    },
  }, (socket, req) => {
    const token = bearer(req);
    const tokenHash = token ? hashToken(token) : '';
    socket.on('close', () => sockets.delete(socket));
    // Defer one macrotask so the client's 'open' handler runs before the first frame is delivered.
    setImmediate(() => {
      // State dropped in between (a sync without companion): ask the app to retry, don't revoke.
      if (!view.companion) { socket.close(1013, 'not ready'); return; }
      if (!deviceFor(tokenHash)) { socket.close(CLOSE_REVOKED, 'revoked'); return; }
      const c = view.companion;
      const sent: Partial<Record<CompanionKind, string>> = {};
      for (const k of KINDS) if (c?.[k]) sent[k] = c[k]!.generatedAt;
      send(socket, { t: 'state', ...(c?.today ? { today: c.today } : {}), ...(c?.tray ? { tray: c.tray } : {}),
        ...(c?.agents ? { agents: c.agents } : {}), bridgeOnline: ctx.bridgeOnline(), synced: view.isSynced });
      if (socket.readyState === socket.OPEN) sockets.set(socket, { tokenHash, sent });
    });
  });

  return {
    bridgeChanged(online) { for (const ws of sockets.keys()) send(ws, { t: 'bridge', online }); },
  };
}
