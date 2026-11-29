import { randomUUID } from 'node:crypto';
import {
  isPermissionMode,
  type AgentRef, type AppEventBody, type EffortLevel, type McpServerStatus, type PermissionMode, type RateLimitInfo, type RunnerEvent,
  type SessionDTO, type SessionSettingsPatch, type SessionSettingsResult, type UserInput,
} from '@af/shared';
import type { Repo, SessionPatch } from '../store/repo.ts';
import type { EventBus } from '../events/bus.ts';
import { RunnerGoneError, type RunHandle, type Runner, type StartOptions } from '../runner/types.ts';
import { AppError } from '../util/errors.ts';
import type { AccountPort } from '../accounts/service.ts';

export interface CreateRequest {
  projectId: string; prompt: UserInput; resumeId?: string | null; title?: string;
  permissionMode?: PermissionMode; effort?: EffortLevel | null;
}
interface Deps { repo: Repo; bus: EventBus; runner: Runner; onExit?: (sessionId: string) => void; accounts?: AccountPort }

export function titleFrom(text: string): string {
  const first = text.trim().split('\n')[0]?.trim() ?? '';
  if (!first) return 'Session mới';
  return first.length > 60 ? first.slice(0, 59) + '…' : first;
}

/** Start flags for a session. A mode the CLI reported but the app does not offer (e.g. bypassPermissions from a
 *  user rule) is never passed back: the app must not launch claude with a mode it would refuse (SP1 §11). */
export function startFlags(s: SessionDTO): Pick<StartOptions, 'permissionMode' | 'effort'> {
  return { permissionMode: isPermissionMode(s.permissionMode) ? s.permissionMode : undefined, effort: s.effort };
}

/** Longest mode string accepted from the CLI's status line (anything longer is noise, not a mode). */
const MAX_MODE_LEN = 64;

/** lastError of a session whose turn was cut off by the daemon stopping; the UI offers to resend the prompt. */
export const INTERRUPTED_BY_RESTART = 'Lượt trả lời bị ngắt vì daemon khởi động lại (vd. release:local) — câu trả lời đã mất, hãy gửi lại tin nhắn.';

/** A turn is in flight: claude may still be answering. */
const midTurn = (state: string | undefined) => state === 'new' || state === 'running' || state === 'waiting';

export const CONTINUE_TEXT ='Tiếp tục công việc đang dở (đã chuyển account do hết limit).';
const hhmm = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : '?');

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

  constructor(private d: Deps) {}

  /** Live MCP status of every running session that reported servers (for the /api/state snapshot). */
  mcpStatus(): Record<string, McpServerStatus[]> { return Object.fromEntries(this.mcp); }

  boot(): void {
    for (const s of this.d.repo.listSessions()) {
      // A turn still in flight means the previous daemon died mid-answer: that answer is lost.
      if (midTurn(s.state)) this.update(s.id, { state: 'suspended', lastError: INTERRUPTED_BY_RESTART });
      else if (s.state === 'idle') this.update(s.id, { state: 'suspended' });
    }
  }

  create(r: CreateRequest): SessionDTO {
    const p = this.d.repo.getProject(r.projectId);
    if (!p) throw new AppError(404, 'Project not found');
    if (!r.prompt.text.trim() && !r.prompt.images?.length) throw new AppError(400, 'Empty message');
    const now = new Date().toISOString();
    const s: SessionDTO = {
      id: randomUUID(), projectId: p.id, cwd: p.root, claudeSessionId: r.resumeId ?? null,
      runner: this.d.runner.kind, state: 'new', title: r.title?.trim() || titleFrom(r.prompt.text),
      tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null,
      permissionMode: r.permissionMode ?? 'default', effort: r.effort ?? null,
      favorite: false,
      needsReview: false,
      accountId: null,
      createdAt: now, updatedAt: now,
    };
    this.d.repo.insertSession(s);
    this.d.bus.publish({ t: 'session.created', session: s });
    this.d.bus.publish({ t: 'message.user', sessionId: s.id, text: r.prompt.text, imageCount: r.prompt.images?.length ?? 0 });
    return this.launch(s, r.prompt);
  }

  async send(id: string, input: UserInput): Promise<SessionDTO> {
    if (!this.d.repo.getSession(id)) throw new AppError(404, 'Session not found');
    if (!input.text.trim() && !input.images?.length) throw new AppError(400, 'Empty message');
    // Wait out an in-flight account switch (fix round 1 #1): otherwise this races handleLimit's own
    // close()/relaunch — h.send() below would fail on the dying handle, and our own catch would relaunch
    // a second time on top of the switch's relaunch. By the time this resolves the new process is live,
    // so the normal path below just sends to it.
    await this.switching.get(id);
    const s = this.d.repo.getSession(id);
    if (!s) throw new AppError(404, 'Session not found');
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
    await h.interrupt();
  }

  /** Deletes a session outright. Refuses while the process is still live: caller must Close first (409). */
  async remove(id: string): Promise<void> {
    const s = this.d.repo.getSession(id);
    if (!s) throw new AppError(404, 'Session not found');
    if (this.live.has(id)) throw new AppError(409, 'Đóng session trước khi xoá');
    this.limitHit.delete(id); this.autoResumes.delete(id); this.userClosed.delete(id);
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

  private launch(s: SessionDTO, prompt: UserInput): SessionDTO {
    const acc = this.d.accounts?.active() ?? null;
    const h = this.d.runner.start({ sessionId: s.id, cwd: s.cwd, resumeId: s.claudeSessionId, prompt, ...startFlags(s), configDir: acc?.configDir ?? null });
    this.live.set(s.id, h);
    this.userClosed.delete(s.id);
    const updated = this.update(s.id, { state: 'running', lastError: null, ...(acc ? { accountId: acc.id } : {}) });
    this.pumps.set(s.id, this.pump(s.id, h));
    return updated;
  }

  private async pump(id: string, h: RunHandle): Promise<void> {
    for await (const ev of h.events) {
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
    if (b.t === 'session.mcp') { if (b.servers.length) this.mcp.set(id, b.servers); else this.mcp.delete(id); }
    // A turn the CLI starts itself (a background task reporting back) arrives while we think it's idle.
    // Only the main agent's activity counts: a background subagent working after the turn ended is not a new turn.
    if (RUNNER_ACTIVITY.has(b.t) && byMain(b) && this.d.repo.getSession(id)?.state === 'idle') this.update(id, { state: 'running' });
    this.d.bus.publish(b);
    if (b.t === 'turn.finished') {
      const s = this.d.repo.getSession(id)!;
      this.update(id, {
        state: this.isWaiting(id) ? 'waiting' : 'idle',
        tokensIn: s.tokensIn + b.usage.input, tokensOut: s.tokensOut + b.usage.output, costUsd: s.costUsd + (b.costUsd ?? 0),
      });
      // Only an error turn (or the process exiting) is the limit actually biting. A rejection followed by a
      // successful turn (e.g. for a window the app does not model) records the limit but never switches.
      if (this.limitHit.has(id) && b.isError) void this.handleLimit(id);
      else if (!b.isError) { this.dropLimit(id); this.autoResumes.delete(id); }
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
    this.waiting.delete(id);
    if (this.mcp.delete(id)) this.d.bus.publish({ t: 'session.mcp', sessionId: id, servers: [] });
    this.d.onExit?.(id);
    const expected = this.stopping.delete(id) || ev.code === 0 || ev.code === 130 || ev.signal === 'SIGINT';
    this.update(id, expected
      ? { state: 'suspended' }
      : { state: 'error', lastError: ev.stderrTail.join('\n') || `claude exited with ${ev.code ?? ev.signal}` });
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
    const from = this.d.repo.getSession(id)?.accountId;
    this.limitHit.delete(id);
    if (!info || !acc || !from) return;
    const until = acc.markLimited(from, info);
    const fail = async (msg: string) => {
      this.autoResumes.delete(id);
      await this.stopProcess(id);
      this.update(id, { state: 'error', lastError: msg });
    };
    if (!acc.autoSwitch()) return fail(`Account ${acc.label(from)} hết limit, reset lúc ${hhmm(until)}`);
    const n = (this.autoResumes.get(id) ?? 0) + 1;
    const target = n > acc.count() ? null : acc.pickTarget(from);
    if (!target) return fail(`Tất cả account đã hết limit — sớm nhất reset lúc ${hhmm(acc.earliestReset())}`);
    this.autoResumes.set(id, n);
    acc.setActive(target.id);
    this.d.bus.publish({ t: 'account.switched', sessionId: id, fromLabel: acc.label(from), toLabel: target.label, window: info.window });
    await this.stopProcess(id);
    if (this.shuttingDown || this.userClosed.has(id)) return; // daemon going down / user closed it: no relaunch
    if (this.live.has(id)) return; // something else already relaunched while we were closing
    const fresh = this.d.repo.getSession(id);
    if (!fresh) return; // session was removed while we were closing
    this.d.bus.publish({ t: 'message.user', sessionId: id, text: CONTINUE_TEXT, imageCount: 0 });
    this.launch(fresh, { text: CONTINUE_TEXT });
  }

  private update(id: string, patch: SessionPatch): SessionDTO {
    // needsReview follows the turn: a new turn clears it, a turn that ends (mid-turn → idle/error/suspended) sets it.
    if (patch.state !== undefined && patch.needsReview === undefined) {
      const prev = this.d.repo.getSession(id)?.state;
      if (midTurn(patch.state)) patch = { ...patch, needsReview: false };
      else if (midTurn(prev)) patch = { ...patch, needsReview: true };
    }
    const s = this.d.repo.updateSession(id, patch);
    this.d.bus.publish({ t: 'session.updated', session: s });
    return s;
  }
}
