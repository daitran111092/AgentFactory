import { createHash } from 'node:crypto';
import type { CompanionDevice, CompanionState, Envelope, AgentsData, TodayData, TrayData } from '@af/shared';
import type { Repo } from '../store/repo.ts';
import { bad } from '../util/errors.ts';

const ENV_KEY = 'companion_envelopes';
const DEV_KEY = 'companion_devices';
const PAIRING_TTL_MS = 5 * 60_000;

type Envelopes = { today?: Envelope<TodayData>; tray?: Envelope<TrayData>; agents?: Envelope<AgentsData> };

/** Ignition Companion state (Today/Tray/Agents envelopes, paired devices, pending pairing code). Pairing is in-memory only
 *  and holds only a sha256 hash; envelopes and devices persist in app_settings. */
export class CompanionStore {
  private envelopes: Envelopes;
  private devs: CompanionDevice[];
  private pairing: { codeHash: string; expiresAtMs: number } | null = null;
  private subs = new Set<(s: CompanionState) => void>();

  constructor(private repo: Pick<Repo, 'getAppSetting' | 'setAppSetting'>, private now: () => number = () => Date.now()) {
    this.envelopes = load<Envelopes>(repo, ENV_KEY, {});
    this.devs = load<CompanionDevice[]>(repo, DEV_KEY, []);
    if (!Array.isArray(this.devs)) this.devs = [];
  }

  state(): CompanionState {
    const live = this.pairing && this.now() <= this.pairing.expiresAtMs ? this.pairing : null;
    return { ...this.envelopes, devices: this.devs.map((d) => ({ ...d })),
      pairing: live ? { codeHash: live.codeHash, expiresAt: new Date(live.expiresAtMs).toISOString() } : null };
  }

  putEnvelope(env: Envelope<unknown>): void {
    (this.envelopes as Record<string, unknown>)[env.kind] = env;
    this.repo.setAppSetting(ENV_KEY, JSON.stringify(this.envelopes));
    this.emit();
  }

  setPairing(code: string): void {
    if (!/^[A-Z2-9]{8}$/.test(code)) throw bad('invalid pairing code');
    this.pairing = { codeHash: createHash('sha256').update(code).digest('hex'), expiresAtMs: this.now() + PAIRING_TTL_MS };
    this.emit();
  }

  addDevice(d: CompanionDevice): void {
    this.pairing = null;
    this.devs = [...this.devs.filter((x) => x.id !== d.id), d];
    this.saveDevices(); this.emit();
  }

  updateDevice(id: string, patch: { fcmToken?: string | null; notify?: boolean }): void {
    const d = this.devs.find((x) => x.id === id);
    if (!d) return;
    if (patch.fcmToken !== undefined) d.fcmToken = patch.fcmToken;
    if (patch.notify !== undefined) d.notify = patch.notify;
    this.saveDevices(); this.emit();
  }

  removeDevice(id: string): boolean {
    const n = this.devs.length;
    this.devs = this.devs.filter((x) => x.id !== id);
    if (this.devs.length === n) return false;
    this.saveDevices(); this.emit();
    return true;
  }

  devices(): { id: string; name: string; pairedAt: string; notify: boolean; hasPush: boolean }[] {
    return this.devs.map((d) => ({ id: d.id, name: d.name, pairedAt: d.pairedAt, notify: d.notify, hasPush: !!d.fcmToken }));
  }

  subscribe(fn: (s: CompanionState) => void): () => void {
    this.subs.add(fn);
    return () => { this.subs.delete(fn); };
  }

  private saveDevices(): void { this.repo.setAppSetting(DEV_KEY, JSON.stringify(this.devs)); }
  private emit(): void {
    if (!this.subs.size) return;
    const s = this.state();
    for (const fn of [...this.subs]) { try { fn(s); } catch (err) { console.error('[companion] subscriber failed', err); } }
  }
}

function load<T>(repo: Pick<Repo, 'getAppSetting'>, key: string, fallback: T): T {
  try { const raw = repo.getAppSetting(key); return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; }
}
