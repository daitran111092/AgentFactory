import type { CompanionState } from '@af/shared';

export type FcmSend = (msg: { token: string; body: string; sessionId?: string }) => Promise<void>;

const WINDOW_MS = 60_000;

/** Real FCM sender (firebase-admin, named app so it cannot collide). Never logs tokens. */
export function makeFcmSend(serviceAccount: object): FcmSend {
  let messagingP: Promise<import('firebase-admin/messaging').Messaging> | null = null;
  const messaging = () => (messagingP ??= (async () => {
    const { initializeApp, cert } = await import('firebase-admin/app');
    const { getMessaging } = await import('firebase-admin/messaging');
    return getMessaging(initializeApp({ credential: cert(serviceAccount as any) }, 'ignition'));
  })());
  return async ({ token, body, sessionId }) => {
    const m = await messaging();
    await m.send({
      token,
      notification: { title: 'Ignition', body },
      android: { collapseKey: 'ignition-agents', notification: { tag: 'ignition-agents', channelId: 'agents' } },
      data: sessionId ? { sessionId } : {},
    });
  };
}

export class AgentPusher {
  private pushed = new Set<string>();
  private lastSend = -Infinity;
  private pending: CompanionState | null = null;
  private timer: unknown = null;
  /** Devices from the latest state seen, so a held push honours revokes / notify:false that arrived meanwhile. */
  private devices: CompanionState['devices'] = [];

  constructor(
    private send: FcmSend,
    private now: () => number = () => Date.now(),
    private schedule: (fn: () => void, ms: number) => unknown = setTimeout,
  ) {}

  onState(state: CompanionState, live: boolean): void {
    this.devices = state.devices;
    const data = state.agents?.data;
    if (!data) return;
    const alert = data.alert;
    if (!live) {
      // A sync carries stale alerts: remember them without pushing.
      if (alert) for (const id of alert.ids) this.pushed.add(id);
    } else if (alert && !alert.ids.every((id) => this.pushed.has(id))) {
      for (const id of alert.ids) this.pushed.add(id);
      if (!data.quiet) this.deliver(state);
    }
    // Keep the current alert's ids too, else an alert outside both lists re-pushes every window.
    const present = new Set([...data.active, ...data.lowPriority].map((i) => i.id).concat(alert?.ids ?? []));
    for (const id of this.pushed) if (!present.has(id)) this.pushed.delete(id);
  }

  private deliver(state: CompanionState): void {
    const wait = this.lastSend + WINDOW_MS - this.now();
    if (wait > 0) {
      this.pending = state;
      if (this.timer === null) this.timer = this.schedule(() => { this.timer = null; const s = this.pending; this.pending = null; if (s) this.fire(s); }, wait);
      return;
    }
    this.fire(state);
  }

  private fire(state: CompanionState): void {
    const data = state.agents?.data;
    const alert = data?.alert;
    if (!data || !alert) return;
    this.lastSend = this.now();
    const sessionId = data.active.find((i) => alert.ids.includes(i.id) && i.sessionId)?.sessionId;
    const body = `${alert.count} đang chờ · ${alert.title}`;
    for (const d of this.devices) {
      if (!d.notify || !d.fcmToken) continue;
      this.send({ token: d.fcmToken, body, ...(sessionId ? { sessionId } : {}) })
        .catch((err) => console.error('[push] FCM send failed:', (err as any)?.code ?? (err as Error)?.message ?? 'error'));
    }
  }
}
