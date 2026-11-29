import type { AppEvent, BridgeToRelay, RelayCmd } from '@af/shared';
import { redactForRelay } from '@af/shared';
import type { SessionManager } from '../sessions/manager.ts';
import type { Broker } from '../interactions/broker.ts';
import type { CompanionStore } from '../companion/store.ts';
import type { Repo } from '../store/repo.ts';

export type BridgeReply = BridgeToRelay;

interface DispatchDeps {
  sessions: Pick<SessionManager, 'send' | 'interrupt' | 'create'>;
  broker: Pick<Broker, 'answer'>;
  repo: Pick<Repo, 'eventsForSession' | 'messagesForSession'>;
  reply: (m: BridgeReply) => void;
  companion?: Pick<CompanionStore, 'addDevice' | 'updateDevice'>;
}

/** Handles relay -> daemon commands. At-most-once: failures are logged, never retried or thrown. */
export function makeDispatcher(d: DispatchDeps): (cmd: RelayCmd) => Promise<void> {
  return async (cmd) => {
    try {
      switch (cmd.t) {
        case 'sendMessage': {
          if (!cmd.text.trim()) { d.reply({ t: 'error', message: 'empty prompt' }); return; }
          await d.sessions.send(cmd.sessionId, { text: cmd.text });
          return;
        }
        case 'answer': { d.broker.answer(cmd.interactionId, cmd.answer); return; }
        case 'interrupt': { await d.sessions.interrupt(cmd.sessionId); return; }
        case 'createSession': {
          if (!cmd.text.trim()) { d.reply({ t: 'error', message: 'empty prompt', reqId: cmd.reqId }); return; }
          try {
            const s = d.sessions.create({ projectId: cmd.projectId, prompt: { text: cmd.text } });
            d.reply({ t: 'created', reqId: cmd.reqId, sessionId: s.id });
          } catch (err) { d.reply({ t: 'error', message: err instanceof Error ? err.message : 'create failed', reqId: cmd.reqId }); }
          return;
        }
        case 'companionDevice': {
          if (!d.companion) return;
          if (cmd.op === 'paired') d.companion.addDevice(cmd.device);
          else {
            const patch: { fcmToken?: string | null; notify?: boolean } = {};
            if (cmd.fcmToken !== undefined) patch.fcmToken = cmd.fcmToken;
            if (cmd.notify !== undefined) patch.notify = cmd.notify;
            d.companion.updateDevice(cmd.id, patch);
          }
          return;
        }
        case 'getHistory': {
          if (cmd.limit !== undefined) {
            const limit = Math.max(1, Math.min(50, Math.floor(cmd.limit)));
            const page = d.repo.messagesForSession(cmd.sessionId, { beforeSeq: cmd.beforeSeq, limit });
            const events = page.events.map(redactForRelay).filter((e): e is AppEvent => e !== null);
            d.reply({ t: 'history', reqId: cmd.reqId, sessionId: cmd.sessionId, events, beforeSeq: cmd.beforeSeq, hasMore: page.hasMore });
            return;
          }
          const raw = d.repo.eventsForSession(cmd.sessionId, { excludeTypes: [] });
          const events = raw.map(redactForRelay).filter((e): e is AppEvent => e !== null);
          d.reply({ t: 'history', reqId: cmd.reqId, sessionId: cmd.sessionId, events });
          return;
        }
      }
    } catch (err) { console.error('[bridge] dispatch failed', err); }
  };
}
