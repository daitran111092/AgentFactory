import type { AgentRef, EffortLevel, PermissionMode, RunnerEvent, SlashCommandDTO, UserInput, Vendor } from '@af/shared';

export interface StartOptions {
  sessionId: string; cwd: string; resumeId?: string | null; prompt?: UserInput;
  /** `--permission-mode`; omitted ⇒ the CLI's own default (user settings). */
  permissionMode?: PermissionMode;
  /** `--effort`; null/omitted ⇒ no flag (spec §2). */
  effort?: EffortLevel | null;
  /** Model id: Claude `--model`, Codex thread `model`, OpenCode ACP `model` config option; null/omitted ⇒ the CLI default. */
  model?: string | null;
  /** Config home of the account to run under — CLAUDE_CONFIG_DIR for Claude, CODEX_HOME for Codex,
   *  OPENCODE_CONFIG_DIR for OpenCode; null/omitted ⇒ the vendor's default account. */
  configDir?: string | null;
  /** Which agent CLI runs the session; omitted ⇒ 'claude'. */
  vendor?: Vendor;
}

/** stream-json control requests the app sends mid-session (spec §2, spiked with claude 2.1.153). */
export type ControlRequest =
  | { subtype: 'set_permission_mode'; mode: PermissionMode }
  | { subtype: 'apply_flag_settings'; settings: { effortLevel: EffortLevel } }
  /** Sent once right after spawn: the response lists the session's slash commands. */
  | { subtype: 'initialize' };

/** The claude process is gone (exited before or while a request was written/answered). */
export class RunnerGoneError extends Error {
  constructor() { super('Session process is not running'); this.name = 'RunnerGoneError'; }
}

export interface RunHandle {
  events: AsyncIterable<RunnerEvent>;
  send(input: UserInput): Promise<void>;
  interrupt(): Promise<void>;
  stop(): Promise<void>;
  agentRefOf(toolUseId: string | null): AgentRef;
  /** Resolves on the matching control_response success; rejects on error/timeout, or RunnerGoneError if the process exits. */
  setPermissionMode(mode: PermissionMode): Promise<void>;
  setEffort(level: EffortLevel): Promise<void>;
}

export interface Runner {
  kind: 'cli' | 'sdk'; start(opts: StartOptions): RunHandle;
  /** One-off probe of the slash commands a Claude session in `cwd` would offer; [] on failure. Absent ⇒ no probe. */
  probeCommands?(opts: { cwd: string; configDir: string | null }): Promise<SlashCommandDTO[]>;
}
