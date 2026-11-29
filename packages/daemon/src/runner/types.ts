import type { AgentRef, EffortLevel, PermissionMode, RunnerEvent, UserInput } from '@af/shared';

export interface StartOptions {
  sessionId: string; cwd: string; resumeId?: string | null; prompt?: UserInput;
  /** `--permission-mode`; omitted ⇒ the CLI's own default (user settings). */
  permissionMode?: PermissionMode;
  /** `--effort`; null/omitted ⇒ no flag (spec §2). */
  effort?: EffortLevel | null;
  /** CLAUDE_CONFIG_DIR of the account to run under; null/omitted ⇒ default account (~/.claude). */
  configDir?: string | null;
}

/** stream-json control requests the app sends mid-session (spec §2, spiked with claude 2.1.153). */
export type ControlRequest =
  | { subtype: 'set_permission_mode'; mode: PermissionMode }
  | { subtype: 'apply_flag_settings'; settings: { effortLevel: EffortLevel } };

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

export interface Runner { kind: 'cli' | 'sdk'; start(opts: StartOptions): RunHandle }
