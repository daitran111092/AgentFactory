/** Auto-degrade (spec §7): average frame time over ~2 s; > `slowMs` (default 25 ms) ⇒ drop bloom, then halve the cloud (24k → 12k → 6k). Never climbs back. */
export class Quality {
  private avg = 16; private n = 0; private level = 0;
  constructor(private readonly slowMs = 25) {}
  frame(ms: number): void {
    this.avg += (ms - this.avg) * 0.05; this.n++;
    if (this.n >= 120 && this.avg > this.slowMs && this.level < 3) { this.level++; this.n = 0; }
  }
  get bloom(): boolean { return this.level < 1; }
  get cloudPoints(): number { return this.level >= 3 ? 6000 : this.level >= 2 ? 12000 : 24000; }
}
