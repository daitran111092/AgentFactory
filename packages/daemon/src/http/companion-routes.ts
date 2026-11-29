import type { FastifyInstance } from 'fastify';
import { isCompanionKind, parseEnvelope } from '@af/shared';
import type { CompanionStore } from '../companion/store.ts';
import { AppError, bad, obj } from '../util/errors.ts';

/** Ignition Companion routes (AF Bearer guard applies to /api). Registration order matters little: `pairing` is a static
 *  segment and wins over `:kind` in find-my-way. */
export function registerCompanionRoutes(app: FastifyInstance, d: { companion: CompanionStore }): void {
  app.put('/api/companion/pairing', async (req, reply) => {
    const code = obj(req.body).code;
    if (typeof code !== 'string') throw bad('code is required');
    d.companion.setPairing(code);
    return reply.code(204).send();
  });
  app.put<{ Params: { kind: string } }>('/api/companion/:kind', { bodyLimit: 262144 }, async (req, reply) => {
    const { kind } = req.params;
    if (!isCompanionKind(kind)) throw bad(`unknown kind: ${kind}`);
    let env;
    try { env = parseEnvelope(kind, req.body); } catch (e) { throw bad(e instanceof Error ? e.message : 'bad envelope'); }
    d.companion.putEnvelope(env);
    return reply.code(204).send();
  });
  app.get('/api/companion/devices', async () => d.companion.devices());
  app.delete<{ Params: { id: string } }>('/api/companion/devices/:id', async (req, reply) => {
    if (!d.companion.removeDevice(req.params.id)) throw new AppError(404, 'device not found');
    return reply.code(204).send();
  });
}
