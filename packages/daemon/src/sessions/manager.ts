import { randomUUID } from 'node:crypto';
import {
  isPermissionMode, t,
  type AgentRef, type AppEventBody, type EffortLevel, type McpServerStatus, type PermissionMode, type RateLimitInfo, type RunnerEvent,
  type SessionDTO, type SessionSettingsPatch, type SlashCommandDTO, type SessionSettingsResult, type UserInput, type Vendor,
} from '@af/shared';
import type { Repo, SessionPatch } from '../store/repo.ts';
import type { EventBus } from '../events/bus.ts';
import { findMcpRemoteServers } from '../runner/mcpRemote.ts';
import { RunnerGoneError, type RunHandle, type Runner, type StartOptions } from '../runner/types.ts';
import { AppError } from '../util/errors.ts';
import type { AccountPort } from '../accounts/service.ts';
import type { AgentTracker } from '../agents/tracker.ts';
import { isBusy } from './idle.ts';
import type { SessionEnvHooks } from '../watch/sessionEnv.ts';

export interface CreateRequest {
  projectId: string; prompt: UserInput; resumeId?: string | null; title?: string; sliceId?: string | null;
  permissionMode?: PermissionMode; effort?: EffortLevel | null; vendor?: Vendor;
  /** Model id for the vendor's CLI; null/omitted ⇒ its default. */
  model?: string | null;
  /** Spawned child (spec session-spawn): family link and the parent's account. */
  parentId?: string | null; following?: boolean; familyColor?: string | null; accountId?: string | null; accountPinned?: boolean;
}
interface Deps {
  repo: Repo; bus: EventBus; runner: Runner; onExit?: (sessionId: string) => void; accounts?: AccountPort;
  /** Subagents, for isBusy (a background subagent keeps an idle session busy). */
  agents?: Pick<AgentTracker, 'list'>; now?: () => number;
  /** After Mark Done has parked the session as `done` (ChildNotifier tells a following parent). */
  onMarkedDone?: (sessionId: string) => void;
  /** HUD env tracker (git + config counts): told when a process starts, a turn ends and the process exits. */
  env?: SessionEnvHooks;
}

/** Why the session's latest turn ended, when it matters to ChildNotifier: an auth failure or another error turn
 *  (a failure to report) or a user interrupt (stay silent). A limit error turn is not marked: the auto-switch keeps
 *  the session busy and the resumed turn reports. Cleared when the session starts a new turn. */
export type TurnEnd = 'auth' | 'error' | 'interrupted';

export function titleFrom(text: string): string {
  const first = text.trim().split('\n')[0]?.trim() ?? '';
  if (!first) return t('session.newTitle');
  return first.length > 60 ? first.slice(0, 59) + '…' : first;
}

/** Start flags for a session. A mode the CLI reported but the app does not offer (e.g. bypassPermissions from a
 *  user rule) is never passed back: the app must not launch claude with a mode it would refuse (SP1 §11). */
export function startFlags(s: SessionDTO): Pick<StartOptions, 'permissionMode' | 'effort' | 'model'> {
  return { permissionMode: isPermissionMode(s.permissionMode) ? s.permissionMode : undefined, effort: s.effort,
    model: s.model ?? null };
}

/** Longest mode string accepted from the CLI's status line (anything longer is noise, not a mode). */
const MAX_MODE_LEN = 64;

/** lastError of a session whose turn was cut off by the daemon stopping; the UI offers to resend the prompt. */
export const INTERRUPTED_BY_RESTART = t('session.interrupted');
/** INTERRUPTED_BY_RESTART once ChildNotifier has told the parent: later restarts must not tell it again. */
export const INTERRUPTED_BY_RESTART_REPORTED = t('session.interruptedReported', { base: INTERRUPTED_BY_RESTART });

/** Stored lastError values written by earlier (Vietnamese) builds, still recognised as an interrupted turn. */
const LEGACY_INTERRUPTED = 'Lượt trả lời bị ngắt vì daemon khởi động lại (vd. release:local) — câu trả lời đã mất, hãy gửi lại tin nhắn.'; // legacy match
export const isInterruptedByRestart = (e: string | null | undefined): boolean => e === INTERRUPTED_BY_RESTART || e === LEGACY_INTERRUPTED;

/** A turn is in flight: claude may still be answering. */
const midTurn = (state: string | undefined) => state === 'new' || state === 'running' || state === 'waiting';

export const CONTINUE_TEXT = t('session.continue');
const hhmm = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '?');

/** clear / updateSettings on a Codex session: the CLI knobs have no Codex counterpart yet (spec §5). */
const CODEX_UNSUPPORTED = t('codex.unsupported');
const OPENCODE_UNSUPPORTED = t('opencode.unsupported');
const unsupportedFor = (v: Vendor): string => (v === 'opencode' ? OPENCODE_UNSUPPORTED : CODEX_UNSUPPORTED);
const vendorName = (v: Vendor): string => (v === 'codex' ? 'Codex' : v === 'opencode' ? 'OpenCode' : 'Claude');

/** setAccount refused: mid-turn or background work that stopProcess would kill (same copy as the UI chip). */
const BUSY_ACCOUNT = t('session.busyAccount');
/** clear refused: same rule as BUSY_ACCOUNT (copy from spec §8). */
const BUSY_CLEAR = t('session.busyClear');
/** A live `/clear` that never reports its result stops holding the session after this long. */
export const CLEAR_TIMEOUT_MS = 30_000;

const RUNNER_ACTIVITY = new Set<AppEventBody['t']>(['message.assistant', 'tool.called', 'tool.result', 'agent.spawned', 'files.touched']);

const byMain = (b: AppEventBody) => (b.t === 'agent.spawned' ? b.parentRef : 'agentRef' in b ? b.agentRef : null) === 'main';

export class SessionManager {
  private live = new Map<string, RunHandle>();
  private pumps = new Map<string, Promise<void>>();
  private waiting = new Map<string, number>();
  private stopping = new Set<string>();
  /** Bumped by onPermissionMode on every `system/status` it applies. applyLive snapshots this before
   *  sending set_permission_mode and only writes its own requested value back if nothing newer landed
   *  through the queue while the request was in flight (final review Minor 1). */
  private modeSeq = new Map<string, number>();
  /** Session → rejection seen on its current process, waiting for the turn to end (or the process to exit). */
  private limitHit = new Map<string, RateLimitInfo>();
  /** Auto-resumes in the current limit streak (spec §4.5 step 6). */
  private autoResumes = new Map<string, number>();
  /** Session → in-flight account switch (fix round 1 #1): guards handleLimit against running twice for the
   *  same session (a second rejection/exit from the same dying process) and lets send() wait out a switch
   *  in progress instead of racing its close()/relaunch. */
  private switching = new Map<string, Promise<void>>();
  /** Set by shutdown(): no account switch may relaunch a session once the daemon is going down. */
  private shuttingDown = false;
  /** Sessions the user closed since their last launch: an account switch racing that close must not
   *  relaunch them (the rejection is still recorded via markLimited). Cleared on the next launch. */
  private userClosed = new Set<string>();
  /** Session → MCP servers its live process reported (in-memory: the connections die with the process). */
  private mcp = new Map<string, McpServerStatus[]>();
  /** Session → slash commands its live Claude process reported (`initialize`); dropped with the process. */
  private commands = new Map<string, SlashCommandDTO[]>();
  /** cwd → latest slash commands seen there (a live session or a probe): the list for a session not started yet. */
  private cwdCommands = new Map<string, SlashCommandDTO[]>();
  /** cwd → probe in flight, shared by concurrent projectCommands() calls. */
  private commandProbes = new Map<string, Promise<SlashCommandDTO[]>>();
  /** Live session → ms epoch of its latest user send / runner event (idle auto-suspend). */
  private activity = new Map<string, number>();
  /** Live session → its `/clear` turn in flight (stdin write → that turn's result / exit / timeout); see clear(). */
  private clearing = new Map<string, { done: Promise<void>; release: () => void; reset: boolean }>();
  /** Sessions being stopped by an idle suspend: their exit is housekeeping, not activity (keeps updated_at). */
  private suspending = new Set<string>();
  /** Sessions whose current turn reported an auth failure: its turn.finished must not clear the expired flag. */
  private authFailedTurn = new Set<string>();
  /** Sessions busy when their account was re-logged in: suspended at their next idle turn end (refreshAccount). */
  private refreshOnIdle = new Set<string>();
  /** Sessions the user interrupted during their current turn (its turn.finished becomes TurnEnd 'interrupted'). */
  private interrupting = new Set<string>();
  /** Session → why its latest turn ended (see TurnEnd); dropped when a new turn starts. */
  private turnEnds = new Map<string, TurnEnd>();

  constructor(private d: Deps) {}

  private now(): number { return (this.d.now ?? Date.now)(); }

  /** Latest user send / runner event / turn end of a live session; null when it has no process. */
  lastTurnEnd(id: string): TurnEnd | null { return this.turnEnds.get(id) ?? null; }

  /** The parent has been told this restart interruption: persisted, so the next daemon start stays quiet. */
  markInterruptReported(id: string): void {
    if (isInterruptedByRestart(this.d.repo.getSession(id)?.lastError)) this.update(id, { lastError: INTERRUPTED_BY_RESTART_REPORTED }, { touch: false });
  }

  lastActivity(id: string): number | null { return this.live.has(id) ? this.activity.get(id) ?? null : null; }

  /** Work still in flight (turn, pending interaction, background subagent, /clear, account switch) — see idle.ts. */
  isBusy(id: string): boolean {
    const s = this.d.repo.getSession(id);
    if (s && (this.clearing.has(id) || this.switching.has(id))) return true;
    return !!s && isBusy(s, this.d.agents?.list() ?? [], this.d.repo.listInteractions('pending'), this.now());
  }

  /** Idle auto-suspend: stops the process like close() but not as a user close, with no error; needsReview
   *  is left as it was (the session is idle, so update() does not touch it). Resumes on the next message.
   *  A pending rejection is consumed (recorded, no switch): its exit must not relaunch the session. */
  async suspend(id: string): Promise<void> {
    if (!this.d.repo.getSession(id)) throw new AppError(404, 'Session not found');
    this.dropLimit(id);
    this.suspending.add(id);
    try { await this.stopProcess(id); } finally { this.suspending.delete(id); }
    // onExit has normally done this already (an expected stop). A send() racing the stop may already have
    // relaunched it: that new process wins.
    if (!this.live.has(id) && this.d.repo.getSession(id)?.state !== 'suspended') this.update(id, { state: 'suspended' }, { touch: false });
  }

  /** After a re-login (relogin spec §5): idle-suspends the account's live, not-busy sessions so the next message
   *  relaunches with fresh credentials. Busy sessions are left alone until their turn ends idle. Returns the suspended ids. */
  async refreshAccount(accountId: string): Promise<string[]> {
    return this.refreshSessions([...this.live.keys()].filter((id) => this.d.repo.getSession(id)?.accountId === accountId));
  }

  /** After an MCP login (`mcp-remote` tokens are shared via ~/.mcp-auth): same idle-suspend as refreshAccount for the
   *  live Claude sessions whose MCP servers (any scope) use `url`; Codex never loads them, so its sessions are left alone.
   *  Returns the suspended ids. */
  async refreshMcp(url: string): Promise<string[]> {
    return this.refreshSessions([...this.live.keys()].filter((id) => {
      const s = this.d.repo.getSession(id);
      return s?.vendor === 'claude' && !!s.cwd && findMcpRemoteServers(s.cwd).some((m) => m.url === url);
    }));
  }

  /** "Kết nối lại" from the MCP list: restart this session's claude (and so its MCP servers) at its next message. */
  async reconnect(sessionId: string): Promise<string[]> {
    return this.live.has(sessionId) ? this.refreshSessions([sessionId]) : [];
  }

  /** Idle ones are suspended now; busy ones at their next idle turn end (refreshOnIdle). */
  private async refreshSessions(mine: string[]): Promise<string[]> {
    const ids = mine.filter((id) => !this.isBusy(id));
    for (const id of mine) if (!ids.includes(id)) this.refreshOnIdle.add(id);
    const done = await Promise.all(ids.map((id) => this.suspend(id).then(() => id, (err) => {
      console.error('[sessions] refresh: suspend failed', id, err);
      return null;
    })));
    return done.filter((id): id is string => id !== null);
  }

  /** Per-session account (spec §5): pins the session to `accountId` and stops its process (not a user close,
   *  no relaunch) — the next message resumes it on that account with --resume. The global default is untouched. */
  async setAccount(id: string, accountId: string): Promise<SessionDTO> {
    const cur = this.d.repo.getSession(id);
    if (!cur) throw new AppError(404, 'Session not found');
    const acc = this.d.accounts;
    if (!acc) throw new AppError(400, 'Accounts not available');
    const st = acc.usability(accountId);
    if (st === null) throw new AppError(400, 'Account not found');
    if (acc.vendorOf(accountId) !== cur.vendor) throw new AppError(400, t('session.otherVendor', { vendor: vendorName(cur.vendor) }));
    if (st === 'logged-out') throw new AppError(400, t('account.notLoggedIn'));
    if (st === 'limited') throw new AppError(409, t('account.limited'));
    // Already on that account: pinning is all there is to do — no process to stop, busy or not (an auto-switch in
    // flight is about to move it, though: that one stays a 409).
    if (cur.accountId === accountId && !this.switching.has(id)) return cur.accountPinned ? cur : this.update(id, { accountPinned: true }, { touch: false });
    if (this.isBusy(id)) throw new AppError(409, BUSY_ACCOUNT);
    this.dropLimit(id);
    await this.stopProcess(id);
    if (this.live.has(id)) throw new AppError(409, BUSY_ACCOUNT); // a racing send() already relaunched it
    return this.update(id, { accountId, accountPinned: true }, { touch: false });
  }

  /** `/clear` (spec §8): resets the Claude conversation, the transcript stays. Live ⇒ `/clear` goes to the process
   *  as a user message with no bubble; the CLI answers conversation_reset (→ session.cleared), a new system/init
   *  (→ the new claude id) and an empty result. Until that result the session is `clearing`: busy, send() waits, and
   *  the result changes neither state nor needsReview. The old claude id is forgotten as soon as /clear is written,
   *  so a process dying before the reset can never resume the cleared conversation. No process ⇒ forget the claude
   *  id: the next message starts a fresh conversation. */
  async clear(id: string): Promise<SessionDTO> {
    const cur = this.d.repo.getSession(id);
    if (!cur) throw new AppError(404, 'Session not found');
    if (cur.vendor !== 'claude') throw new AppError(400, unsupportedFor(cur.vendor));
    if (this.isBusy(id)) throw new AppError(409, BUSY_CLEAR);
    const h = this.live.get(id);
    if (h) {
      const dyingPump = this.pumps.get(id);
      this.startClearing(id);
      // Before the write: a fast conversation_reset + system/init during send() must keep its new id.
      this.update(id, { claudeSessionId: null, ctxUsed: null, ctxWindow: null, ctxCached: null });
      try {
        await h.send({ text: '/clear' });
        this.activity.set(id, this.now());
        return this.d.repo.getSession(id)!;
      } catch {
        this.endClearing(id, false);
        await dyingPump; // process gone: clear the stored conversation instead
        if (this.live.has(id)) throw new AppError(409, BUSY_CLEAR); // a racing send() already relaunched it
      }
    }
    this.d.bus.publish({ t: 'session.cleared', sessionId: id });
    return this.update(id, { claudeSessionId: null, ctxUsed: null, ctxWindow: null, ctxCached: null });
  }

  private startClearing(id: string): void {
    let release!: () => void;
    const done = new Promise<void>((r) => { release = r; });
    const timer = setTimeout(() => this.endClearing(id), CLEAR_TIMEOUT_MS);
    timer.unref?.();
    this.clearing.set(id, { done, release: () => { clearTimeout(timer); release(); }, reset: false });
  }

  /** The `/clear` turn is over (its result, the process exiting, or the timeout): release send()s waiting on it.
   *  The claude id is already gone, so a turn that never reported conversation_reset still gets its divider. */
  private endClearing(id: string, announce = true): boolean {
    const c = this.clearing.get(id);
    if (!c) return false;
    this.clearing.delete(id);
    if (announce && !c.reset) this.d.bus.publish({ t: 'session.cleared', sessionId: id });
    c.release();
    return true;
  }

  /** Live MCP status of every running session that reported servers (for the /api/state snapshot). */
  mcpStatus(): Record<string, McpServerStatus[]> { return Object.fromEntries(this.mcp); }

  /** Slash commands of every live session that reported them (for the /api/state snapshot). */
  commandsStatus(): Record<string, SlashCommandDTO[]> { return Object.fromEntries(this.commands); }

  /** Slash commands for a project's new/empty composer: the list last seen in its root, else a one-off probe of
   *  claude on the project's default Claude account (cached per cwd; concurrent calls share the probe).
   *  Throws 404 for an unknown project; [] when the runner cannot probe. */
  async projectCommands(projectId: string): Promise<SlashCommandDTO[]> {
    const p = this.d.repo.getProject(projectId);
    if (!p) throw new AppError(404, 'Project not found');
    const cwd = p.root;
    const cached = this.cwdCommands.get(cwd);
    if (cached) return cached;
    const inflight = this.commandProbes.get(cwd);
    if (inflight) return inflight;
    const probe = this.d.runner.probeCommands;
    if (!probe) return [];
    const port = this.d.accounts;
    const projAcc = p.accountId;
    const configDir = !port ? null
      : projAcc && port.vendorOf(projAcc) === 'claude' && port.usability(projAcc) === 'ok' ? port.configDirOf(projAcc)
        : port.active('claude').configDir;
    const run = probe.call(this.d.runner, { cwd, configDir })
      .catch(() => [] as SlashCommandDTO[])
      .then((cmds) => {
        // An empty result (failure/timeout) is not cached: the next request tries again.
        if (cmds.length && !this.cwdCommands.has(cwd)) this.cwdCommands.set(cwd, cmds);
        return this.cwdCommands.get(cwd) ?? cmds;
      })
      .finally(() => this.commandProbes.delete(cwd));
    this.commandProbes.set(cwd, run);
    return run;
  }

  boot(): void {
    for (const s of this.d.repo.listSessions()) {
      // A turn still in flight means the previous daemon died mid-answer: that answer is lost.
      if (midTurn(s.state)) this.update(s.id, { state: 'suspended', lastError: INTERRUPTED_BY_RESTART });
      else if (s.state === 'idle') this.update(s.id, { state: 'suspended' }, { touch: false });
    }
  }

  create(r: CreateRequest): SessionDTO {
    const p = this.d.repo.getProject(r.projectId);
    if (!p) throw new AppError(404, 'Project not found');
    if (!r.prompt.text.trim() && !r.prompt.images?.length) throw new AppError(400, 'Empty message');
    // A resume id is a Claude conversation (history): it can only continue on Claude.
    const vendor = r.resumeId ? 'claude' : this.resolveVendor(r.vendor, p.accountId);
    const codex = vendor === 'codex';
    if (codex && !this.d.accounts?.hasUsable('codex')) throw new AppError(400, t('account.noCodex'));
    if (vendor === 'opencode' && !this.d.accounts?.hasUsable('opencode')) throw new AppError(400, t('account.noOpencode'));
    const now = new Date().toISOString();
    const s: SessionDTO = {
      id: randomUUID(), projectId: p.id, sliceId: r.sliceId ?? null, cwd: p.root, claudeSessionId: r.resumeId ?? null,
      runner: this.d.runner.kind, state: 'new', title: r.title?.trim() || titleFrom(r.prompt.text),
      tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null,
      // Codex has neither knob (spec §5): whatever the UI still sends is dropped, the defaults are stored.
      permissionMode: (!codex && r.permissionMode) || 'default', effort: codex ? null : r.effort ?? null,
      model: r.model ?? null,
      favorite: false,
      needsReview: false,
      vendor,
      accountId: r.accountId ?? null,
      accountPinned: r.accountPinned ?? false, ctxUsed: null, ctxWindow: null, ctxCached: null, groupId: null, archivedAt: null,
      parentId: r.parentId ?? null, following: r.following ?? false, familyColor: r.familyColor ?? null, inReview: false,
      createdAt: now, updatedAt: now,
    };
    this.d.repo.insertSession(s);
    this.d.bus.publish({ t: 'session.created', session: s });
    this.d.bus.publish({ t: 'message.user', sessionId: s.id, text: r.prompt.text, imageCount: r.prompt.images?.length ?? 0 });
    return this.launch(s, r.prompt);
  }

  /** Spec §4: the request's vendor → the vendor of the project's default account → `defaultVendor`. An implicit
   *  non-Claude vendor with no usable account falls back to Claude (only an explicit pick gets the "no account" 400). */
  private resolveVendor(explicit: Vendor | undefined, projectAccountId: string | null | undefined): Vendor {
    if (explicit) return explicit;
    const port = this.d.accounts;
    const v = (projectAccountId ? port?.vendorOf(projectAccountId) : null) ?? port?.defaultVendor() ?? 'claude';
    return v !== 'claude' && !port?.hasUsable(v) ? 'claude' : v;
  }

  async send(id: string, input: UserInput): Promise<SessionDTO> {
    if (!this.d.repo.getSession(id)) throw new AppError(404, 'Session not found');
    if (!input.text.trim() && !input.images?.length) throw new AppError(400, 'Empty message');
    this.activity.set(id, this.now());
    // Wait out an in-flight account switch (fix round 1 #1): otherwise this races handleLimit's own
    // close()/relaunch — h.send() below would fail on the dying handle, and our own catch would relaunch
    // a second time on top of the switch's relaunch. By the time this resolves the new process is live,
    // so the normal path below just sends to it.
    await this.switching.get(id);
    // A `/clear` still being processed: this message belongs after the reset (and its divider).
    await this.clearing.get(id)?.done;
    const s = this.d.repo.getSession(id);
    if (!s) throw new AppError(404, 'Session not found');
    // Writing to an archived session brings it back (to its group); runner housekeeping never does.
    if (s.archivedAt !== null) this.update(id, { archivedAt: null });
    this.d.bus.publish({ t: 'message.user', sessionId: id, text: input.text, imageCount: input.images?.length ?? 0 });
    const h = this.live.get(id);
    if (h) {
      try {
        await h.send(input);
        return this.update(id, { state: this.isWaiting(id) ? 'waiting' : 'running' });
      } catch {
        await this.pumps.get(id);
        const fresh = this.d.repo.getSession(id)!;
        return this.launch(fresh, input);
      }
    }
    return this.launch(s, input);
  }

  /**
   * Spec §3.2. Live process ⇒ each provided field is sent as its own control request and persisted
   * (published) the instant the CLI accepts it — never as one later merged write. A merged write racing
   * a concurrent CLI-side status change (a `system/status` permissionMode landing while, say, the effort
   * request is still in flight) would silently resurrect the stale requested value over it (fix round 1
   * #1); per-field writes close that race entirely. No process ⇒ the whole patch is stored for the next
   * start. A control failure (other than the process being gone) is a 502; whatever had already been
   * persisted for an earlier field in the same call stays persisted — this is how Ruling R2 ("mode
   * succeeds, then effort fails ⇒ persist the mode, still 502") falls out, with no special case needed.
   * The process dying mid-request (`RunnerGoneError`) is not a hard failure (Review Focus 2): once its
   * exit is fully processed, if something else (e.g. a concurrent send()) already relaunched it, that
   * fresh handle gets one retry (fix round 1 #7); otherwise the whole patch is stored for the next start.
   */
  async updateSettings(id: string, patch: SessionSettingsPatch): Promise<SessionSettingsResult> {
    const s = this.d.repo.getSession(id);
    if (!s) throw new AppError(404, 'Session not found');
    if (s.vendor === 'codex') throw new AppError(400, CODEX_UNSUPPORTED);
    const next: SessionPatch = {};
    if (patch.permissionMode !== undefined) next.permissionMode = patch.permissionMode;
    if (patch.effort !== undefined) next.effort = patch.effort;
    if (Object.keys(next).length === 0) throw new AppError(400, 'Nothing to change: send permissionMode and/or effort');

    const h = this.live.get(id);
    if (!h) return { session: this.storeForNextStart(id, next), appliesOnRestart: false };
    // Captured now, before any control call can trigger an exit: a relaunch racing in overwrites this
    // session's `pumps` entry with a fresh, indefinitely-running promise (for the NEW handle) the moment
    // it happens, which — if we re-read `this.pumps.get(id)` only after catching RunnerGoneError below —
    // would make us await the wrong (never-settling) promise and hang forever.
    const dyingPump = this.pumps.get(id);

    const appliesOnRestart = patch.effort === null && s.effort !== null;
    try {
      await this.applyLive(id, h, patch);
      return { session: this.d.repo.getSession(id)!, appliesOnRestart };
    } catch (err) {
      if (!(err instanceof RunnerGoneError)) throw new AppError(502, `claude did not apply the change: ${(err as Error).message}`);
    }

    await dyingPump; // the exit is being processed: once done the session is suspended/error
    const relaunched = this.live.get(id); // something else may have raced a relaunch while we awaited the pump
    if (!relaunched) return { session: this.storeForNextStart(id, next), appliesOnRestart: false };
    try {
      await this.applyLive(id, relaunched, patch); // one retry on the fresh handle; a redundant resend of an
      return { session: this.d.repo.getSession(id)!, appliesOnRestart }; // already-applied field is harmless
    } catch (err) {
      if (!(err instanceof RunnerGoneError)) throw new AppError(502, `claude did not apply the change: ${(err as Error).message}`);
      return { session: this.storeForNextStart(id, next), appliesOnRestart: false }; // gone again: stop retrying
    }
  }

  /** Sends each provided field as its own control request, persisting (and publishing) it the moment the CLI
   *  accepts it — see updateSettings' doc comment for why this can't be a single merged write. */
  private async applyLive(id: string, h: RunHandle, patch: SessionSettingsPatch): Promise<void> {
    if (patch.permissionMode !== undefined) {
      const seq = this.modeSeq.get(id) ?? 0;
      await h.setPermissionMode(patch.permissionMode);
      // The real CLI always follows a successful set_permission_mode with its own `system/status`,
      // processed through the queue in stream order by onPermissionMode — and that status can already
      // report a *further* change by the time this await resumes (final review Minor 1). If the queue
      // has moved since we sent the request, trust it instead of resurrecting our own stale value.
      if ((this.modeSeq.get(id) ?? 0) === seq) this.update(id, { permissionMode: patch.permissionMode });
    }
    if (patch.effort) {
      await h.setEffort(patch.effort);
      this.update(id, { effort: patch.effort });
    } else if (patch.effort === null) {
      this.update(id, { effort: null }); // can't be pushed to a running process; applies on restart
    }
  }

  /** No live process to send control requests to: store the patch outright for the next start. */
  private storeForNextStart(id: string, patch: SessionPatch): SessionDTO {
    const cur = this.d.repo.getSession(id)!;
    const changed = (Object.keys(patch) as (keyof SessionPatch)[]).some((k) => cur[k] !== patch[k]);
    return changed ? this.update(id, patch) : cur;
  }

  async interrupt(id: string): Promise<void> {
    const h = this.live.get(id);
    if (!h) throw new AppError(409, 'Session is not running');
    // Only a turn in flight can be interrupted: a stale Stop (UI/relay) must not silence a later settle.
    if (midTurn(this.d.repo.getSession(id)?.state)) this.interrupting.add(id);
    await h.interrupt();
  }

  /** Deletes a session outright. Refuses while the process is still live: caller must Close first (409). */
  async remove(id: string): Promise<void> {
    const s = this.d.repo.getSession(id);
    if (!s) throw new AppError(404, 'Session not found');
    if (this.live.has(id)) throw new AppError(409, t('session.closeBeforeDelete'));
    this.limitHit.delete(id); this.autoResumes.delete(id); this.userClosed.delete(id); this.activity.delete(id); this.refreshOnIdle.delete(id);
    this.turnEnds.delete(id);
    this.d.env?.exited(id);
    this.d.repo.deleteSession(id);
    this.d.bus.publish({ t: 'session.removed', sessionId: id, projectId: s.projectId });
  }

  /** Stops the session's claude process; the session becomes 'suspended' and resumes on the next message. */
  async close(id: string): Promise<void> {
    if (!this.d.repo.getSession(id)) throw new AppError(404, 'Session not found');
    // A user close wins over a pending limit: the rejection is recorded, but nothing may relaunch it.
    this.userClosed.add(id);
    this.dropLimit(id);
    await this.stopProcess(id);
  }

  /** "Mark Done": stops the process like close() (its open questions go stale via onExit), then parks the
   *  session as `done` with no review dot (and out of In Review). Refused while a turn is running; waiting/idle/suspended/error/new all may. */
  async markDone(id: string): Promise<SessionDTO> {
    const s = this.d.repo.getSession(id);
    if (!s) throw new AppError(404, 'Session not found');
    if (s.state === 'running') throw new AppError(409, t('session.runningMarkDone'));
    await this.close(id);
    const done = this.update(id, { state: 'done', needsReview: false, inReview: false });
    this.d.bus.publish({ t: 'session.reviewed', sessionId: id }); // the line drops its 👋
    this.d.onMarkedDone?.(id);
    return done;
  }

  /** Stops the live process (if any) and waits for its exit to be processed. Used by close() and by the
   *  switch routine itself, which must not mark the session as user-closed. */
  private async stopProcess(id: string): Promise<void> {
    const h = this.live.get(id);
    if (!h) return; // already closed
    this.stopping.add(id);
    const pump = this.pumps.get(id);
    await h.stop();
    await pump;
  }

  /** Consumes a pending rejection without switching: the account is still limited on that window. */
  private dropLimit(id: string): void {
    const info = this.limitHit.get(id);
    if (!info) return;
    this.limitHit.delete(id);
    const accountId = this.d.repo.getSession(id)?.accountId;
    if (accountId) this.d.accounts?.markLimited(accountId, info);
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    for (const id of [...this.limitHit.keys()]) this.dropLimit(id);
    const entries = [...this.live.entries()];
    const busy = entries.filter(([id]) => midTurn(this.d.repo.getSession(id)?.state)).map(([id]) => id);
    await Promise.all(entries.map(([id, h]) => { this.stopping.add(id); return h.stop(); }));
    await Promise.all(entries.map(([id]) => this.pumps.get(id)));
    for (const id of busy) this.update(id, { lastError: INTERRUPTED_BY_RESTART });
  }

  isLive(id: string): boolean { return this.live.has(id); }

  accountInUse(accountId: string): boolean {
    return [...this.live.keys()].some((id) => this.d.repo.getSession(id)?.accountId === accountId);
  }

  agentRefOf(sessionId: string, toolUseId: string | null): AgentRef {
    return this.live.get(sessionId)?.agentRefOf(toolUseId) ?? 'main';
  }

  setWaiting(sessionId: string, waiting: boolean): void {
    const n = Math.max(0, (this.waiting.get(sessionId) ?? 0) + (waiting ? 1 : -1));
    this.waiting.set(sessionId, n);
    const s = this.d.repo.getSession(sessionId);
    if (!s) return;
    if (n > 0 && s.state === 'running') this.update(sessionId, { state: 'waiting' });
    if (n === 0 && s.state === 'waiting') this.update(sessionId, { state: 'running' });
  }

  private isWaiting(id: string) { return (this.waiting.get(id) ?? 0) > 0; }

  /** The account to launch on, all of the session's vendor (codex spec §4): the pinned one while usable, else the
   *  project's default while usable, else that vendor's active() — an unusable pin falls back, is cleared and
   *  announced (accounts spec §5, user decision (a): never block or wait). A pin or project default of the other
   *  vendor is not a candidate: such a pin is dropped silently. */
  private pickAccount(s: SessionDTO): { acc: { id: string; configDir: string | null } | null; fallback: AppEventBody | null; unpin: boolean } {
    const port = this.d.accounts;
    if (!port) return { acc: null, fallback: null, unpin: false };
    const same = (id: string | null | undefined): id is string => !!id && port.vendorOf(id) === s.vendor;
    const projAcc = this.d.repo.getProject(s.projectId)?.accountId;
    const to = same(projAcc) && port.usability(projAcc) === 'ok' ? { id: projAcc, configDir: port.configDirOf(projAcc) } : port.active(s.vendor);
    if (!s.accountPinned || !s.accountId) return { acc: to, fallback: null, unpin: false };
    if (!same(s.accountId)) return { acc: to, fallback: null, unpin: true };
    const st = port.usability(s.accountId);
    // Falling back to the very same account is no fallback: launch on it, keep the pin.
    if (st === 'ok' || to.id === s.accountId) return { acc: { id: s.accountId, configDir: port.configDirOf(s.accountId) }, fallback: null, unpin: false };
    return { acc: to, fallback: { t: 'account.fallback', sessionId: s.id, fromLabel: port.label(s.accountId), toLabel: port.label(to.id),
      reason: st === 'limited' ? 'limited' : 'logged-out' }, unpin: true };
  }

  private launch(s: SessionDTO, prompt: UserInput): SessionDTO {
    const { acc, fallback, unpin } = this.pickAccount(this.d.repo.getSession(s.id) ?? s);
    const h = this.d.runner.start({ sessionId: s.id, cwd: s.cwd, resumeId: s.claudeSessionId, prompt, ...startFlags(s),
      configDir: acc?.configDir ?? null, vendor: s.vendor });
    this.live.set(s.id, h);
    this.activity.set(s.id, this.now());
    this.userClosed.delete(s.id);
    const updated = this.update(s.id, { state: 'running', lastError: null, ...(acc ? { accountId: acc.id } : {}), ...(unpin ? { accountPinned: false } : {}) });
    if (fallback) this.d.bus.publish(fallback);
    this.pumps.set(s.id, this.pump(s.id, h));
    this.d.env?.started(s.id, updated.cwd);
    return updated;
  }

  private async pump(id: string, h: RunHandle): Promise<void> {
    for await (const ev of h.events) {
      if (this.live.get(id) === h) this.activity.set(id, this.now()); // every event, even ones dropped below
      try {
        if (ev.kind === 'event') this.onEvent(id, ev.body);
        else if (ev.kind === 'permissionMode') this.onPermissionMode(id, ev.mode);
        else if (ev.kind === 'rateLimit') this.onRateLimit(id, ev.info);
        else this.onExit(id, ev);
      } catch (err) {
        console.error('[sessions] failed to handle runner event', err);
      }
    }
  }

  private onEvent(id: string, b: AppEventBody): void {
    if (b.t === 'session.claudeId') { this.update(id, { claudeSessionId: b.claudeSessionId }); return; }
    // Runner-only: updates the row (only the fields present), never lands in the event log or the bus.
    if (b.t === 'session.context') {
      const cur = this.d.repo.getSession(id);
      const patch: { ctxUsed?: number; ctxWindow?: number; ctxCached?: number } = {};
      if (typeof b.used === 'number' && b.used !== cur?.ctxUsed) patch.ctxUsed = b.used;
      if (typeof b.cached === 'number' && b.cached !== cur?.ctxCached) patch.ctxCached = b.cached;
      if (typeof b.window === 'number' && b.window !== cur?.ctxWindow) patch.ctxWindow = b.window;
      if (Object.keys(patch).length) this.update(id, patch, { touch: false });
      return;
    }
    // Runner-only: the account's login expired — flag it, one notice; no state change, nothing is resent.
    if (b.t === 'session.authFailed') {
      const aid = this.d.repo.getSession(id)?.accountId;
      const port = this.d.accounts;
      this.authFailedTurn.add(id);
      if (aid && port && port.markExpired(aid)) this.d.bus.publish({ t: 'account.expired', sessionId: id, accountId: aid, label: port.label(aid) });
      return;
    }
    if (b.t === 'session.compacted') {
      this.d.bus.publish(b);
      this.update(id, { ctxUsed: null });
      return;
    }
    if (b.t === 'session.cleared') {
      const c = this.clearing.get(id);
      if (c) c.reset = true;
      this.d.bus.publish(b);
      // Until the new system/init lands, a resume must not bring the old conversation back.
      this.update(id, { claudeSessionId: null, ctxUsed: null, ctxWindow: null, ctxCached: null });
      return;
    }
    if (b.t === 'session.mcp') { if (b.servers.length) this.mcp.set(id, b.servers); else this.mcp.delete(id); }
    if (b.t === 'session.commands') {
      if (!b.commands.length) { if (!this.commands.delete(id)) return; }
      else {
        this.commands.set(id, b.commands);
        const cwd = this.d.repo.getSession(id)?.cwd;
        if (cwd) this.cwdCommands.set(cwd, b.commands);
      }
      // Each event carries the full list: only the latest row of the session is worth keeping in the log.
      const ev = this.d.bus.publish(b);
      this.d.repo.pruneCommandsEvents(id, ev.seq);
      return;
    }
    // A turn the CLI starts itself (a background task reporting back) arrives while we think it's idle.
    // Only the main agent's activity counts: a background subagent working after the turn ended is not a new turn.
    if (RUNNER_ACTIVITY.has(b.t) && byMain(b) && this.d.repo.getSession(id)?.state === 'idle') this.update(id, { state: 'running' });
    this.d.bus.publish(b);
    if (b.t === 'turn.finished') {
      this.d.env?.turnFinished(id);
      const s = this.d.repo.getSession(id)!;
      const authFailed = this.authFailedTurn.delete(id);
      const interrupted = this.interrupting.delete(id);
      // The `/clear` turn's own (empty) result: not a turn to review, and the state stays as it is.
      if (this.endClearing(id)) {
        this.update(id, { tokensIn: s.tokensIn + b.usage.input, tokensOut: s.tokensOut + b.usage.output, costUsd: s.costUsd + (b.costUsd ?? 0) });
        return;
      }
      // Recorded before the state update: its session.updated is what ChildNotifier reacts to.
      if (authFailed) this.turnEnds.set(id, 'auth');
      else if (interrupted) this.turnEnds.set(id, 'interrupted');
      else if (b.isError && !this.limitHit.has(id)) this.turnEnds.set(id, 'error');
      this.update(id, {
        state: this.isWaiting(id) ? 'waiting' : 'idle',
        tokensIn: s.tokensIn + b.usage.input, tokensOut: s.tokensOut + b.usage.output, costUsd: s.costUsd + (b.costUsd ?? 0),
      });
      // Only an error turn (or the process exiting) is the limit actually biting. A rejection followed by a
      // successful turn (e.g. for a window the app does not model) records the limit but never switches.
      if (this.limitHit.has(id) && b.isError) void this.handleLimit(id);
      else if (!b.isError) { this.dropLimit(id); this.autoResumes.delete(id); }
      // A good turn proves the account's login works again (terminal re-login without a credentials signal),
      // unless this very turn was the auth failure.
      if (!b.isError && !authFailed && s.accountId) this.d.accounts?.clearExpired(s.accountId);
      // Re-logged in mid-turn: now idle, pick up the fresh credentials like refreshAccount does.
      if (this.refreshOnIdle.has(id) && this.d.repo.getSession(id)?.state === 'idle' && !this.isBusy(id) && !this.switching.has(id)) {
        this.refreshOnIdle.delete(id);
        void this.suspend(id).catch((err) => console.error('[sessions] refresh after re-login: suspend failed', id, err));
      }
    }
  }

  /** The CLI is the source of truth while running (spec §3.3): any mode it reports is stored verbatim, published only on change. */
  private onPermissionMode(id: string, mode: string): void {
    const m = mode.trim();
    if (!m || m.length > MAX_MODE_LEN) return;
    this.modeSeq.set(id, (this.modeSeq.get(id) ?? 0) + 1);
    const s = this.d.repo.getSession(id);
    if (s && s.permissionMode !== m) this.update(id, { permissionMode: m });
  }

  private onExit(id: string, ev: Extract<RunnerEvent, { kind: 'exit' }>): void {
    this.live.delete(id);
    this.activity.delete(id);
    this.waiting.delete(id);
    this.endClearing(id);
    this.authFailedTurn.delete(id);
    this.interrupting.delete(id);
    this.refreshOnIdle.delete(id);
    if (this.mcp.delete(id)) this.d.bus.publish({ t: 'session.mcp', sessionId: id, servers: [] });
    if (this.commands.delete(id)) {
      const ce = this.d.bus.publish({ t: 'session.commands', sessionId: id, commands: [] });
      this.d.repo.pruneCommandsEvents(id, ce.seq);
    }
    this.d.env?.exited(id);
    this.d.onExit?.(id);
    const expected = this.stopping.delete(id) || ev.code === 0 || ev.code === 130 || ev.signal === 'SIGINT';
    this.update(id, expected
      ? { state: 'suspended' }
      : { state: 'error', lastError: ev.stderrTail.join('\n') || `claude exited with ${ev.code ?? ev.signal}` },
    { touch: !(expected && this.suspending.has(id)) });
    if (this.limitHit.has(id)) void this.handleLimit(id);
  }

  private onRateLimit(id: string, info: RateLimitInfo): void {
    const acc = this.d.accounts;
    const accountId = this.d.repo.getSession(id)?.accountId;
    if (!acc || !accountId) return;
    acc.recordUsage(accountId, info);
    // A switch already in flight (or its close() already stopping the process) owns this rejection's
    // streak — a second rejected event from the same dying process must not re-arm and trigger another
    // handleLimit on top of it (fix round 1 #1).
    if (info.status === 'rejected' && !this.limitHit.has(id) && !this.switching.has(id) && !this.stopping.has(id)) {
      this.limitHit.set(id, info);
    }
  }

  /**
   * Spec §4.5, fire-and-forget entry point for the pump-loop call sites (onEvent/onExit): they never await
   * this, since it awaits the pump itself via close(). Gates on `switching` so a second rejection/exit for
   * the same dying process can't start a second switch (fix round 1 #1), and gives send() something to
   * wait on instead of racing the switch's own close()/relaunch. Never rejects — any failure from
   * doHandleLimit is caught, logged and reflected on the session here, so the `void` call sites can't turn
   * into an unhandled rejection that takes the whole process down (fix round 1 #2).
   */
  private handleLimit(id: string): Promise<void> {
    const inFlight = this.switching.get(id);
    if (inFlight) return inFlight;
    const run = this.doHandleLimit(id)
      .catch((err) => {
        console.error('[sessions] auto-switch failed', err);
        if (this.d.repo.getSession(id)) this.update(id, { state: 'error', lastError: (err as Error).message });
      })
      .finally(() => this.switching.delete(id));
    this.switching.set(id, run);
    return run;
  }

  private async doHandleLimit(id: string): Promise<void> {
    const info = this.limitHit.get(id);
    const acc = this.d.accounts;
    const cur = this.d.repo.getSession(id);
    const from = cur?.accountId;
    const vendor = cur?.vendor ?? 'claude';
    this.limitHit.delete(id);
    if (!info || !acc || !from) return;
    const until = acc.markLimited(from, info);
    const fail = async (msg: string) => {
      this.autoResumes.delete(id);
      await this.stopProcess(id);
      this.update(id, { state: 'error', lastError: msg });
    };
    if (!acc.autoSwitch()) return fail(t('account.limitedUntil', { label: acc.label(from), time: hhmm(until) }));
    const n = (this.autoResumes.get(id) ?? 0) + 1;
    // pickTarget stays within the vendor, so do the hops (accounts of the other vendor are never tried).
    const target = n > acc.count(vendor) ? null : acc.pickTarget(from);
    if (!target) return fail(t('account.allLimited', { time: hhmm(acc.earliestReset(vendor)) }));
    this.autoResumes.set(id, n);
    acc.setActive(target.id);
    // The pinned account is exhausted: the session moves with the switch (account.switched tells the user).
    if (this.d.repo.getSession(id)?.accountPinned) this.update(id, { accountPinned: false });
    this.d.bus.publish({ t: 'account.switched', sessionId: id, fromLabel: acc.label(from), toLabel: target.label, window: info.window });
    await this.stopProcess(id);
    if (this.shuttingDown || this.userClosed.has(id)) return; // daemon going down / user closed it: no relaunch
    if (this.live.has(id)) return; // something else already relaunched while we were closing
    const fresh = this.d.repo.getSession(id);
    if (!fresh) return; // session was removed while we were closing
    this.d.bus.publish({ t: 'message.user', sessionId: id, text: CONTINUE_TEXT, imageCount: 0 });
    this.launch(fresh, { text: CONTINUE_TEXT });
  }

  private update(id: string, patch: SessionPatch, opts?: { touch?: boolean }): SessionDTO {
    // needsReview follows the turn: a new turn clears it, a turn that ends (mid-turn → idle/error/suspended) sets it.
    if (patch.state !== undefined && patch.needsReview === undefined) {
      const prev = this.d.repo.getSession(id)?.state;
      if (midTurn(patch.state)) {
        patch = { ...patch, needsReview: false };
        if (!midTurn(prev)) { this.turnEnds.delete(id); this.interrupting.delete(id); } // a new turn: forget the last one's end
      }
      else if (midTurn(prev)) patch = { ...patch, needsReview: true };
    }
    // A running session never stays in Archived: a turn that starts (or was already under way when it got archived) brings it back.
    if (patch.archivedAt === undefined) {
      const cur = this.d.repo.getSession(id);
      if (cur && cur.archivedAt !== null && (midTurn(cur.state) || midTurn(patch.state))) patch = { ...patch, archivedAt: null };
    }
    const s = this.d.repo.updateSession(id, patch, opts);
    this.d.bus.publish({ t: 'session.updated', session: s });
    return s;
  }
}
