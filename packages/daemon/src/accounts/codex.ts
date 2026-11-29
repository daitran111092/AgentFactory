import { execFile, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import readline from 'node:readline';
import type { RateLimitInfo, UsageWindow } from '@af/shared';
import { exitedOk, type AuthCli, type AuthStatus, type LoginProcess } from './auth.ts';

export type Cmd = { command: string; args: string[] };

/** Env for a `codex` child: an account's CODEX_HOME, or none (default Codex account = ~/.codex — never inherit one). */
export function codexEnv(home: string | null, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const { CODEX_HOME: _inherited, ...rest } = base;
  return home ? { ...rest, CODEX_HOME: home } : rest;
}

/** What one short `codex app-server` call tells us: `account/read` + `account/rateLimits/read` (no model call). */
export interface CodexSnapshot { account: Record<string, any> | null; rateLimits: Record<string, any> | null }

const iso = (sec: unknown): string | null =>
  typeof sec === 'number' && Number.isFinite(sec) ? new Date(sec * 1000).toISOString() : null;

function win(w: any): UsageWindow | null {
  const pct = w?.usedPercent;
  const at = iso(w?.resetsAt);
  if (typeof pct !== 'number' || !Number.isFinite(pct) || !at) return null;
  return { used: Math.min(1, Math.max(0, pct / 100)), resetsAt: at };
}

/** `account/rateLimits/read` result → RateLimitInfo. Codex's primary window is 5 h (300 min), secondary a week. */
export function parseCodexRateLimits(res: unknown): RateLimitInfo | null {
  if (!res || typeof res !== 'object') return null;
  const r = res as Record<string, any>;
  const rl = r.rateLimitsByLimitId?.codex ?? r.rateLimits;
  if (!rl || typeof rl !== 'object') return null;
  const byMins = (m: number) => [rl.primary, rl.secondary].find((w) => w?.windowDurationMins === m);
  const fiveHour = win(byMins(300) ?? rl.primary), week = win(byMins(10080) ?? rl.secondary);
  const rejected = r.ordinaryUsageAllowed === false || rl.rateLimitReachedType != null;
  if (!rejected) return { status: 'allowed', window: null, resetsAt: null, fiveHour, week };
  const weekFull = !!week && week.used >= 1, fiveFull = !!fiveHour && fiveHour.used >= 1;
  // A full week outlasts a full 5 h window: that is when the account is usable again.
  return { status: 'rejected', window: weekFull ? 'seven_day' : fiveFull ? 'five_hour' : null,
    resetsAt: weekFull ? week!.resetsAt : fiveFull ? fiveHour!.resetsAt : null, fiveHour, week };
}

export function parseCodexAccount(snap: CodexSnapshot): AuthStatus {
  const a = snap.account?.account;
  if (!a || typeof a !== 'object') return { loggedIn: false, email: null, plan: null };
  return { loggedIn: true, email: typeof a.email === 'string' ? a.email : null,
    plan: typeof a.planType === 'string' ? a.planType : null };
}

/** Spawns `codex app-server`, does the JSON-RPC handshake, asks for the account and its rate limits, then exits.
 *  A logged-out home answers `account: null` and an error for the rate limits — both end up as nulls. */
export function readCodex(codex: Cmd, home: string | null, timeoutMs = 20_000): Promise<CodexSnapshot> {
  return new Promise((resolve) => {
    const out: CodexSnapshot = { account: null, rateLimits: null };
    let pending = 2, done = false;
    try {
      if (home) mkdirSync(home, { recursive: true });           // codex refuses a CODEX_HOME that does not exist
      const child = spawn(codex.command, [...codex.args, 'app-server'], { env: codexEnv(home), stdio: ['pipe', 'pipe', 'ignore'] });
      const finish = () => { if (done) return; done = true; clearTimeout(timer); child.kill('SIGTERM'); resolve(out); };
      const timer = setTimeout(finish, timeoutMs);
      const send = (o: unknown) => { if (child.stdin.writable) child.stdin.write(JSON.stringify(o) + '\n'); };
      child.on('error', finish);
      child.on('close', finish);
      child.stdin.on('error', () => {});
      readline.createInterface({ input: child.stdout }).on('line', (raw) => {
        let m: any;
        try { m = JSON.parse(raw); } catch { return; }
        if (!m || typeof m !== 'object') return;
        if (m.id === 1) {
          send({ method: 'initialized' });
          send({ id: 2, method: 'account/read', params: {} });
          send({ id: 3, method: 'account/rateLimits/read' });
        } else if (m.id === 2 || m.id === 3) {
          if (m.id === 2) out.account = m.result ?? null; else out.rateLimits = m.result ?? null;
          if (--pending === 0) finish();
        }
      });
      send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'agent-factory', version: '0' } } });
    } catch { resolve(out); }
  });
}

export async function probeCodexUsage(codex: Cmd, home: string | null): Promise<RateLimitInfo | null> {
  return parseCodexRateLimits((await readCodex(codex, home)).rateLimits);
}

export class CodexAuthCli implements AuthCli {
  constructor(private codex: Cmd, private read: (home: string | null) => Promise<CodexSnapshot> = (h) => readCodex(codex, h)) {}

  async status(home: string | null): Promise<AuthStatus> { return parseCodexAccount(await this.read(home)); }

  /** `codex login` serves the OAuth callback on localhost and opens the browser itself — no TTY needed. */
  login(home: string | null): LoginProcess {
    if (home) mkdirSync(home, { recursive: true });
    const child = spawn(this.codex.command, [...this.codex.args, 'login'], { env: codexEnv(home), stdio: 'ignore' });
    child.on('error', () => {});
    return { cancel: () => { if (child.exitCode === null) child.kill('SIGTERM'); }, done: exitedOk(child) };
  }

  logout(home: string | null): Promise<void> {
    return new Promise((resolve) => {
      execFile(this.codex.command, [...this.codex.args, 'logout'], { env: codexEnv(home), timeout: 10_000 }, () => resolve());
    });
  }
}
