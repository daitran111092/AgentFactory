import { readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { hubLabelOf, type ProjectDTO } from '@af/shared';
import type { Repo } from '../store/repo.ts';
import type { EventBus } from '../events/bus.ts';

export interface MemberOf { hubId: string; mount: string }

const safeRealpath = (p: string): string | null => { try { return realpathSync(p); } catch { return null; } };
const safeList = (d: string): string[] => { try { return readdirSync(d); } catch { return []; } };

/**
 * Hub members (spec hub-member-projects): a project whose root is what some v1 Hub's
 * `components/<mount>` resolves to. Never the Hub itself, never another v1 Hub; when several
 * Hubs claim a project the one with the smaller label wins. Keyed by member project id.
 */
export function computeMembers(
  projects: ProjectDTO[],
  realpath: (p: string) => string | null = safeRealpath,
  list: (dir: string) => string[] = safeList,
): Map<string, MemberOf> {
  const byReal = new Map<string, ProjectDTO>();
  for (const p of projects) {
    if (p.aidlc === 'v1') continue;
    const real = realpath(p.root);
    if (real) byReal.set(real, p);
  }
  const out = new Map<string, MemberOf>();
  const hubs = projects.filter((p) => p.aidlc === 'v1').sort((a, b) => hubLabelOf(a).localeCompare(hubLabelOf(b)));
  for (const hub of hubs) {
    const dir = join(hub.root, 'components');
    for (const mount of [...list(dir)].sort()) {
      const real = realpath(join(dir, mount));
      const member = real ? byReal.get(real) : undefined;
      if (member && member.id !== hub.id && !out.has(member.id)) out.set(member.id, { hubId: hub.id, mount });
    }
  }
  return out;
}

interface Deps { repo: Repo; bus: EventBus; intervalMs?: number; compute?: typeof computeMembers }

const same = (a: MemberOf | null, b: MemberOf | null): boolean =>
  a === null || b === null ? a === b : a.hubId === b.hubId && a.mount === b.mount;

/** Polls Hub mounts; a changed memberOf lands on the project and goes out as project.updated. */
export class MemberTracker {
  private timer: NodeJS.Timeout | null = null;

  constructor(private d: Deps) {}

  tick(): void {
    const projects = this.d.repo.listVisibleProjects();
    const members = (this.d.compute ?? computeMembers)(projects);
    for (const p of projects) {
      const next = members.get(p.id) ?? null;
      if (same(p.memberOf ?? null, next)) continue; // unset ≡ null: a never-member is not announced
      this.d.repo.setProjectMember(p.id, next);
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
