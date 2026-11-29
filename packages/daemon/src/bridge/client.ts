import type { AppEvent, BridgeSync, CompanionState, BridgeToRelay, RelayCmd, RelayToBridge } from '@af/shared';
import { redactForRelay } from '@af/shared';
import type { EventBus } from '../events/bus.ts';
import type { RelayClientConfig } from './config.ts';

export interface RelaySocket {
  send(data: string): void;
  close(): void;
  onMessage(fn: (data: string) => void): void;
  onOpen(fn: () => void): void;
  onClose(fn: () => void): void;
}

interface Deps {
  cfg: RelayClientConfig;
  bus: EventBus;
  connect: (url: string, headers: Record<string, string>) => RelaySocket;
  onCmd: (cmd: RelayCmd) => void;
  /** Full state sent after hello on every connect, so a restarted relay knows every live session. */
  sync?: () => BridgeSync;
  /** Companion state changes (Ignition Companion): each change is sent as a `companion` frame while connected. */
  companion?: { subscribe(fn: (s: CompanionState) => void): () => void };
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => unknown;
}

export class BridgeClient {
  private sock: RelaySocket | null = null;
  private off: (() => void) | null = null;
  private offCompanion: (() => void) | null = null;
  private lastAcked = 0;
  private attempt = 0;
  private stopped = false;
  private readonly schedule: (fn: () => void, ms: number) => unknown;
  private timer: unknown = null;
  /** Project and group ids the relay knows from the last sync: a session outside them triggers a fresh sync. */
  private knownProjects = new Set<string>();
  private knownGroups = new Set<string>();

  constructor(private d: Deps) { this.schedule = d.schedule ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; }); }

  start(): void { this.stopped = false; this.open(); }
  stop(): void {
    this.stopped = true;
    if (this.timer) { clearTimeout(this.timer as ReturnType<typeof setTimeout>); this.timer = null; }
    this.off?.(); this.off = null; this.offCompanion?.(); this.offCompanion = null; this.sock?.close(); this.sock = null;
  }

  backoffMs(attempt: number): number {
    const base = Math.min(30_000, 1000 * 2 ** attempt);
    return base >= 30_000 ? 30_000 : Math.floor(base * (0.5 + Math.random() * 0.5));
  }

  /** Send a frame on the live socket; no-op when not connected. */
  sendToRelay(m: BridgeToRelay): void { this.sock?.send(JSON.stringify(m)); }

  private sendSync(sock: RelaySocket): void {
    if (!this.d.sync) return;
    try {
      const snap = this.d.sync();
      this.knownProjects = new Set(snap.projects.map((p) => p.id));
      this.knownGroups = new Set(snap.groups.map((g) => g.id));
      sock.send(JSON.stringify({ t: 'sync', ...snap }));
    } catch (err) { console.error('[bridge] sync failed', err); }
  }

  private push(ev: AppEvent): void {
    if (this.d.sync && this.sock && (ev.t === 'session.created' || ev.t === 'session.updated')
      && (!this.knownProjects.has(ev.session.projectId) || (ev.session.groupId && !this.knownGroups.has(ev.session.groupId)))) {
      this.sendSync(this.sock);
    }
    const red = redactForRelay(ev);
    if (red && this.sock) this.sock.send(JSON.stringify({ t: 'event', event: red }));
  }

  private open(): void {
    if (this.stopped) return;
    try {
      const url = new URL(this.d.cfg.relayUrl);
      url.searchParams.set('secret', this.d.cfg.bridgeSecret);
      const headers: Record<string, string> = {};
      if (this.d.cfg.cfAccessClientId) headers['CF-Access-Client-Id'] = this.d.cfg.cfAccessClientId;
      if (this.d.cfg.cfAccessClientSecret) headers['CF-Access-Client-Secret'] = this.d.cfg.cfAccessClientSecret;
      const sock = this.d.connect(url.toString(), headers);
      this.sock = sock;
      sock.onOpen(() => {
        if (this.stopped || this.sock !== sock) return;
        try {
          this.attempt = 0;
          // A fresh daemon has nothing to catch up on: the sync carries the state, so skip replaying the whole log.
          if (this.lastAcked === 0) this.lastAcked = this.d.bus.lastSeq();
          sock.send(JSON.stringify({ t: 'hello', lastSeq: this.lastAcked }));
          this.sendSync(sock);
          for (const ev of this.d.bus.since(this.lastAcked)) this.push(ev);
          this.off?.();
          this.off = this.d.bus.subscribe((ev) => this.push(ev));
          this.offCompanion?.();
          this.offCompanion = this.d.companion?.subscribe((state) => this.sendToRelay({ t: 'companion', state })) ?? null;
        } catch (err) { console.error('[bridge] onOpen failed', err); }
      });
      sock.onMessage((raw) => {
        if (this.sock !== sock) return;
        let m: RelayToBridge; try { m = JSON.parse(raw); } catch { return; }
        if (!m || typeof m !== 'object') return;
        if (m.t === 'ack') { if (m.seq > this.lastAcked) this.lastAcked = m.seq; }
        else if (m.t === 'cmd') { try { this.d.onCmd(m.cmd); } catch (err) { console.error('[bridge] onCmd failed', err); } }
      });
      sock.onClose(() => {
        if (this.sock !== sock) return;
        this.off?.(); this.off = null; this.offCompanion?.(); this.offCompanion = null; this.sock = null;
        if (this.stopped) return;
        this.timer = this.schedule(() => this.open(), this.backoffMs(this.attempt++));
      });
    } catch (err) {
      console.error('[bridge] open failed; will retry', err);
      this.sock = null;
      if (!this.stopped) this.timer = this.schedule(() => this.open(), this.backoffMs(this.attempt++));
    }
  }
}
