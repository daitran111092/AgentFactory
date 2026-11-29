/** Which stage the camera and the engineer face (spec §6): the newest started scene, held ≥ holdSec; a pinned stage wins. */
export class Focus {
  private cur: string | null = null;
  private since = -Infinity;
  private pin_: string | null = null;
  constructor(private readonly holdSec = 4) {}
  pin(rootId: string | null): void { this.pin_ = rootId; }
  get pinned(): string | null { return this.pin_; }
  update(now: number, starts: { rootId: string; startedAt: number; running: boolean }[]): string | null {
    if (this.pin_ && !starts.some((s) => s.rootId === this.pin_)) this.pin_ = null;
    if (this.pin_) return (this.cur = this.pin_);
    if (!starts.length) return (this.cur = null);
    const running = starts.filter((s) => s.running);
    const best = running.length ? running.reduce((a, b) => (b.startedAt >= a.startedAt ? b : a)) : starts[starts.length - 1];
    const stillThere = starts.some((s) => s.rootId === this.cur);
    if (!stillThere || (best.rootId !== this.cur && now - this.since >= this.holdSec)) { this.cur = best.rootId; this.since = now; }
    return this.cur;
  }
}
