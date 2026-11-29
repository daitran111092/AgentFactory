import type { AppEventBody, EffortLevel, PermissionMode, RunnerEvent, UserInput } from '@af/shared';
import { AsyncQueue } from '../src/util/queue.ts';
import { RunnerGoneError, type ControlRequest, type RunHandle, type Runner, type StartOptions } from '../src/runner/types.ts';

export class FakeHandle implements RunHandle {
  q = new AsyncQueue<RunnerEvent>();
  events = this.q;
  sent: UserInput[] = [];
  interrupted = false;
  closed = false;
  controls: ControlRequest[] = [];
  /** 'ok' answers success; 'error' rejects like a control_response error; 'gone' exits the process mid-request;
   *  'errorEffort' accepts set_permission_mode but rejects apply_flag_settings — a partial-failure double used by
   *  the Ruling R2 tests (permissionMode takes effect, then the effort control fails). */
  controlMode: 'ok' | 'error' | 'gone' | 'errorEffort' = 'ok';
  /** When set, a successful apply_flag_settings control emits this mode via emitMode() just before
   *  resolving — simulates a `system/status` landing mid-flight while the effort request is still in
   *  flight (fix round 1 #1 race test). */
  emitModeOnEffort: string | null = null;
  /** When set, a successful set_permission_mode control emits this (different) mode via emitMode()
   *  just before resolving — simulates the real CLI's own status line for a *further* mode change
   *  landing in the same stdout batch as the control_response for our own request, ahead of the
   *  direct write applyLive would otherwise make (final review Minor 1 race test). */
  emitModeOnPermission: string | null = null;
  async send(i: UserInput) { if (this.closed) throw new RunnerGoneError(); this.sent.push(i); }
  async interrupt() { this.interrupted = true; }
  async stop() { if (!this.closed) this.exit(0); }
  agentRefOf() { return 'main' as const; }
  setPermissionMode(mode: PermissionMode) { return this.control({ subtype: 'set_permission_mode', mode }); }
  setEffort(level: EffortLevel) { return this.control({ subtype: 'apply_flag_settings', settings: { effortLevel: level } }); }
  emit(body: AppEventBody) { this.q.push({ kind: 'event', body }); }
  /** What CliRunner pushes for a `system/status` line carrying permissionMode. */
  emitMode(mode: string) { this.q.push({ kind: 'permissionMode', mode }); }
  exit(code: number | null, stderrTail: string[] = [], signal: string | null = null) {
    this.closed = true; this.q.push({ kind: 'exit', code, signal, stderrTail }); this.q.close();
  }
  private async control(r: ControlRequest): Promise<void> {
    if (this.closed) throw new RunnerGoneError();
    this.controls.push(r);
    if (this.controlMode === 'error') throw new Error('claude rejected the request');
    if (this.controlMode === 'gone') { this.exit(0); throw new RunnerGoneError(); }
    if (this.controlMode === 'errorEffort' && r.subtype === 'apply_flag_settings') throw new Error('effort rejected by policy');
    if (this.emitModeOnEffort && r.subtype === 'apply_flag_settings') {
      // Resolve only after the pump loop has had a chance to consume the emitted event, so a test
      // asserting on the final persisted state isn't itself racing the manager's own event loop.
      this.emitMode(this.emitModeOnEffort);
      await tick();
    }
    if (this.emitModeOnPermission && r.subtype === 'set_permission_mode') {
      this.emitMode(this.emitModeOnPermission);
      await tick();
    }
  }
}

export class FakeRunner implements Runner {
  readonly kind = 'cli' as const;
  starts: { opts: StartOptions; h: FakeHandle }[] = [];
  /** When set, start() throws this instead of creating a handle — simulates a spawn failure (e.g. ENOENT)
   *  for the account fix-round-1 test covering a relaunch that fails mid-switch. */
  throwOnStart: Error | null = null;
  start(opts: StartOptions) {
    if (this.throwOnStart) throw this.throwOnStart;
    const h = new FakeHandle();
    if (opts.prompt) h.sent.push(opts.prompt);
    this.starts.push({ opts, h });
    return h;
  }
  get last() { return this.starts.at(-1)!.h; }
}

export const tick = () => new Promise((r) => setImmediate(r));
