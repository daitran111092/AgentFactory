import { describe, it, expect, beforeEach } from 'vitest';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppEvent, ProjectDTO } from '@af/shared';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';
import { EventBus } from '../../src/events/bus.ts';
import { MemberTracker, computeMembers } from '../../src/watch/members.ts';
import { tmpDir } from '../helpers.ts';

const proj = (id: string, root: string, over: Partial<ProjectDTO> = {}): ProjectDTO =>
  ({ id, root, name: id, aidlc: 'v0.8', visible: true, createdAt: '', ...over });

/** Fake fs: `links` maps a path to its realpath (identity when absent); `dirs` maps a dir to its entries. */
function fakeFs(links: Record<string, string | null>, dirs: Record<string, string[]>) {
  return {
    realpath: (p: string) => (p in links ? links[p] : p),
    list: (d: string) => dirs[d] ?? [],
  };
}

describe('computeMembers', () => {
  it('makes a project mounted under a v1 Hub\'s components/ a member of that Hub', () => {
    const fs = fakeFs({ '/hub/components/web-portal': '/web' }, { '/hub/components': ['web-portal', 'alpha'] });
    const m = computeMembers([proj('H', '/hub', { aidlc: 'v1' }), proj('P', '/web')], fs.realpath, fs.list);
    expect(m.get('P')).toEqual({ hubId: 'H', mount: 'web-portal' });
    expect(m.size).toBe(1);
  });

  it('ignores non-v1 parents, v1 targets and the Hub itself', () => {
    const fs = fakeFs(
      { '/plain/components/x': '/web', '/hub/components/self': '/hub', '/hub/components/other': '/hub2' },
      { '/plain/components': ['x'], '/hub/components': ['self', 'other'] },
    );
    const m = computeMembers([
      proj('PL', '/plain', { aidlc: 'none' }), proj('P', '/web'),
      proj('H', '/hub', { aidlc: 'v1' }), proj('H2', '/hub2', { aidlc: 'v1' }),
    ], fs.realpath, fs.list);
    expect(m.size).toBe(0);
  });

  it('picks the Hub with the smaller label when two claim the same project', () => {
    const fs = fakeFs(
      { '/b/components/o': '/web', '/a/components/o': '/web' },
      { '/b/components': ['o'], '/a/components': ['o'] },
    );
    const m = computeMembers([
      proj('HB', '/b', { aidlc: 'v1', hubName: 'B Hub' }), proj('HA', '/a', { aidlc: 'v1', hubName: 'A Hub' }), proj('P', '/web'),
    ], fs.realpath, fs.list);
    expect(m.get('P')?.hubId).toBe('HA');
  });

  it('skips dangling links and unreadable components/', () => {
    const fs = fakeFs({ '/hub/components/gone': null }, { '/hub/components': ['gone'] });
    expect(computeMembers([proj('H', '/hub', { aidlc: 'v1' }), proj('P', '/web')], fs.realpath, fs.list).size).toBe(0);
    expect(computeMembers([proj('H', '/nope', { aidlc: 'v1' }), proj('P', '/web')]).size).toBe(0);
  });

  it('works on the real fs with symlinks (default realpath/list)', () => {
    const hub = tmpDir('af-hub-'), web = tmpDir('af-web-');
    mkdirSync(join(hub, 'components'));
    symlinkSync(web, join(hub, 'components', 'web-portal'));
    symlinkSync(join(hub, 'missing'), join(hub, 'components', 'dangling'));
    writeFileSync(join(hub, 'components', 'README.md'), 'x');
    const m = computeMembers([proj('H', hub, { aidlc: 'v1' }), proj('P', web)]);
    expect(m.get('P')).toEqual({ hubId: 'H', mount: 'web-portal' });
  });
});

describe('MemberTracker', () => {
  let repo: Repo, bus: EventBus, published: AppEvent[];
  const updates = () => published.filter((e) => e.t === 'project.updated') as Extract<AppEvent, { t: 'project.updated' }>[];
  beforeEach(() => {
    repo = new Repo(openDb(':memory:'));
    bus = new EventBus(repo);
    published = [];
    bus.subscribe((e) => published.push(e));
  });

  it('sets memberOf live, publishes only on change, and clears it when the mount goes away', () => {
    const hubRoot = tmpDir('af-hub-'), webRoot = tmpDir('af-web-');
    mkdirSync(join(hubRoot, 'components'));
    symlinkSync(webRoot, join(hubRoot, 'components', 'web-portal'));
    const hub = repo.registerProject({ root: hubRoot, aidlc: 'v1', visible: true });
    const web = repo.registerProject({ root: webRoot, aidlc: 'v0.8', visible: true });
    const t = new MemberTracker({ repo, bus });

    t.tick();
    expect(repo.getProject(web.id)!.memberOf).toEqual({ hubId: hub.id, mount: 'web-portal' });
    expect(updates().map((e) => e.project.id)).toEqual([web.id]);

    t.tick();
    expect(updates()).toHaveLength(1);

    rmSync(join(hubRoot, 'components', 'web-portal'));
    t.tick();
    expect(repo.getProject(web.id)!.memberOf).toBeNull();
    expect(updates().map((e) => [e.project.id, e.project.memberOf])).toEqual([[web.id, { hubId: hub.id, mount: 'web-portal' }], [web.id, null]]);
  });
});
