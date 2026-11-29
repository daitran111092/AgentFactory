import type { RunHandle, Runner, StartOptions } from './types.ts';

/** Routes start() to the vendor's runner (spec §5): SessionManager sees one Runner and only passes `vendor`. */
export class VendorRunner implements Runner {
  readonly kind = 'cli' as const;
  constructor(private r: { claude: Runner; codex: Runner }) {}
  start(opts: StartOptions): RunHandle {
    return (opts.vendor ?? 'claude') === 'codex' ? this.r.codex.start(opts) : this.r.claude.start(opts);
  }
}
