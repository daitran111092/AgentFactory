import type { SlashCommandDTO } from '@af/shared';
import type { RunHandle, Runner, StartOptions } from './types.ts';

/** Routes start() to the vendor's runner (spec §5): SessionManager sees one Runner and only passes `vendor`. */
export class VendorRunner implements Runner {
  readonly kind = 'cli' as const;
  constructor(private r: { claude: Runner; codex: Runner; opencode: Runner }) {}
  start(opts: StartOptions): RunHandle {
    const vendor = opts.vendor ?? 'claude';
    return vendor === 'codex' ? this.r.codex.start(opts)
      : vendor === 'opencode' ? this.r.opencode.start(opts)
        : this.r.claude.start(opts);
  }
  /** Slash commands are a Claude-only feature (Codex / OpenCode: no list). */
  probeCommands(opts: { cwd: string; configDir: string | null }): Promise<SlashCommandDTO[]> {
    return this.r.claude.probeCommands?.(opts) ?? Promise.resolve([]);
  }
}
