import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import readline from 'node:readline';
import type { RateLimitInfo, Vendor } from '@af/shared';
import { claudeEnv } from './env.ts';
import { parseRateLimit } from './rateLimit.ts';
import type { AccountService } from './service.ts';

/** One tiny haiku call whose only purpose is the `rate_limit_event` (spec §4.4). No user hooks, no MCP, and no
 *  transcript persisted (it would otherwise land in ~/.claude/projects and pollute History/project suggestions). */
export function probeUsage(claude: { command: string; args: string[] }, configDir: string | null, cwd: string, timeoutMs = 60_000): Promise<RateLimitInfo | null> {
  return new Promise((resolve) => {
    let info: RateLimitInfo | null = null;
    try {
      mkdirSync(cwd, { recursive: true });
      const child = spawn(claude.command, [...claude.args, '-p', 'hi', '--model', 'haiku', '--output-format', 'stream-json', '--verbose',
        '--setting-sources', 'project', '--strict-mcp-config', '--no-session-persistence'], { cwd, env: claudeEnv(configDir), stdio: ['ignore', 'pipe', 'ignore'] });
      const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
      child.on('error', () => { clearTimeout(timer); resolve(null); });
      readline.createInterface({ input: child.stdout }).on('line', (raw) => {
        try { const l = JSON.parse(raw); if (l?.type === 'rate_limit_event') info = parseRateLimit(l.rate_limit_info) ?? info; } catch { /* noise */ }
      });
      child.on('close', () => { clearTimeout(timer); resolve(info); });
    } catch {
      // cwd cannot be created, or spawn threw synchronously (e.g. bad options) — no process to probe with.
      resolve(null);
    }
  });
}

export interface UsagePollerDeps {
  accounts: AccountService; probe: (configDir: string | null, vendor: Vendor) => Promise<RateLimitInfo | null>;
  /** Freshness of the active account's usage. Other logged-in accounts use the (sparser) `idleStaleMs`. */
  staleMs?: number; idleStaleMs?: number; tickMs?: number; now?: () => number;
}

export class UsagePoller {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private lastTry = new Map<string, number>();
  private now: () => number;
  constructor(private d: UsagePollerDeps) { this.now = d.now ?? Date.now; }

  start(): void { if (!this.timer) this.timer = setInterval(() => void this.tick(), this.d.tickMs ?? 60_000); }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }

  /** At most one probe per tick: the active account first, then the stalest other logged-in account, so N accounts
   *  cost N tiny haiku calls spread over time instead of a burst. Expired or still-limited accounts are skipped. */
  async tick(): Promise<void> {
    const t = this.now();
    const activeId = this.d.accounts.settings().activeAccountId;
    const due = this.d.accounts.list().filter((a) => {
      if (!a.loggedIn || a.authExpired) return false;
      if (a.vendor === 'opencode') return false; // no account-wide quota windows to probe
      if (a.limitedUntil && Date.parse(a.limitedUntil) > t) return false;
      const stale = a.id === activeId ? (this.d.staleMs ?? 600_000) : (this.d.idleStaleMs ?? 1_800_000);
      if (a.usageAt && t - Date.parse(a.usageAt) < stale) return false;
      return t - (this.lastTry.get(a.id) ?? -Infinity) >= stale;
    });
    const age = (a: { usageAt: string | null }) => (a.usageAt ? Date.parse(a.usageAt) : -Infinity);
    const next = due.find((a) => a.id === activeId) ?? due.sort((x, y) => age(x) - age(y))[0];
    if (next) await this.refresh(next.id);
  }

  async refresh(id: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.lastTry.set(id, this.now());
    try {
      const info = await this.d.probe(this.d.accounts.configDirOf(id), this.d.accounts.vendorOf(id) ?? 'claude');
      if (!info) return;
      if (info.status === 'rejected') this.d.accounts.markLimited(id, info);
      else this.d.accounts.recordUsage(id, info);
    } catch (err) {
      // A throwing probe (e.g. a bug in the caller's `probe` fn) must not crash the interval loop or
      // leave `busy` stuck forever — `finally` below always resets it regardless of this catch.
      console.error('[accounts] usage probe failed', err);
    } finally { this.busy = false; }
  }
}
