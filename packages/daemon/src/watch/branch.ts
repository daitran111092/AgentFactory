import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Repo } from '../store/repo.ts';
import type { EventBus } from '../events/bus.ts';

/**
 * The branch checked out at `root` (short sha when detached), or null when `root` is not a git
 * checkout. Reads `.git/HEAD` directly — no `git` process — and follows a linked worktree's
 * `.git` file (`gitdir: …`) to its real HEAD.
 */
export function readBranch(root: string): string | null {
  try {
    const dotGit = join(root, '.git');
    let gitDir = dotGit;
    if (statSync(dotGit).isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'));
      if (!m) return null;
      gitDir = resolve(root, m[1].trim());
    }
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim();
    const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
    if (ref) return ref[1];
    return /^[0-9a-f]{7,}$/i.test(head) ? head.slice(0, 7) : null;
  } catch {
    return null;
  }
}

interface Deps { repo: Repo; bus: EventBus; intervalMs?: number; read?: (root: string) => string | null }

/** Polls each visible project's git branch; a change lands on the project and goes out as project.updated. */
export class BranchTracker {
  private timer: NodeJS.Timeout | null = null;

  constructor(private d: Deps) {}

  tick(): void {
    const read = this.d.read ?? readBranch;
    for (const p of this.d.repo.listVisibleProjects()) {
      const branch = read(p.root);
      if (p.branch === branch) continue;
      this.d.repo.setProjectBranch(p.id, branch);
      this.d.bus.publish({ t: 'project.updated', project: this.d.repo.getProject(p.id)! });
    }
  }

  start(): void {
    this.tick();
    this.stop();
    this.timer = setInterval(() => this.tick(), this.d.intervalMs ?? 5_000);
    this.timer.unref();
  }

  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
}
