import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';
import type { Slice } from '@af/shared';

let repo: Repo;
beforeEach(() => { repo = new Repo(openDb(':memory:')); });

const s = (id: string, projectId: string, title = id): Slice => ({
  id: `${projectId}:${id}`, localId: id, projectId, title,
  lifecycle: 'in-progress', lifecycleRaw: 'in-progress',
  currentStage: 'S3', nextHumanGate: null, components: [], branch: null,
  source: `/tmp/${projectId}/${id}.md`, hasPendingGate: false,
});

describe('slices_cache', () => {
  it('upserts slices and reads them back', () => {
    const p = repo.registerProject({ root: '/tmp/p1', name: 'p1', aidlc: 'v0.8', visible: true });
    repo.upsertSlices(p.id, [s('SLICE-A', p.id), s('SLICE-B', p.id)], {});
    const out = repo.getSlicesByProject(p.id);
    expect(out.map((x) => x.localId).sort()).toEqual(['SLICE-A', 'SLICE-B']);
    expect(out[0].projectId).toBe(p.id);
  });

  it('replaces the whole set for a project', () => {
    const p = repo.registerProject({ root: '/tmp/p2', name: 'p2', aidlc: 'v0.8', visible: true });
    repo.upsertSlices(p.id, [s('A', p.id)], {});
    repo.upsertSlices(p.id, [s('B', p.id), s('C', p.id)], {});
    expect(repo.getSlicesByProject(p.id).map((x) => x.localId).sort()).toEqual(['B', 'C']);
  });

  it('scopes slices by project (no bleed-through)', () => {
    const p1 = repo.registerProject({ root: '/tmp/pA', name: 'pA', aidlc: 'v0.8', visible: true });
    const p2 = repo.registerProject({ root: '/tmp/pB', name: 'pB', aidlc: 'v0.8', visible: true });
    repo.upsertSlices(p1.id, [s('X', p1.id)], {});
    repo.upsertSlices(p2.id, [s('X', p2.id)], {});
    expect(repo.getSlicesByProject(p1.id)).toHaveLength(1);
    expect(repo.getSlicesByProject(p2.id)).toHaveLength(1);
    expect(repo.getSliceById(`${p1.id}:X`)!.projectId).toBe(p1.id);
  });

  it('deletes slices for a project without touching others', () => {
    const p1 = repo.registerProject({ root: '/tmp/pC', name: 'pC', aidlc: 'v0.8', visible: true });
    const p2 = repo.registerProject({ root: '/tmp/pD', name: 'pD', aidlc: 'v0.8', visible: true });
    repo.upsertSlices(p1.id, [s('X', p1.id)], {});
    repo.upsertSlices(p2.id, [s('Y', p2.id)], {});
    repo.deleteSlicesForProject(p1.id);
    expect(repo.getSlicesByProject(p1.id)).toEqual([]);
    expect(repo.getSlicesByProject(p2.id)).toHaveLength(1);
  });

  it('getAllSlices returns all slices across projects', () => {
    const p1 = repo.registerProject({ root: '/tmp/pE', name: 'pE', aidlc: 'v0.8', visible: true });
    const p2 = repo.registerProject({ root: '/tmp/pF', name: 'pF', aidlc: 'v0.8', visible: true });
    repo.upsertSlices(p1.id, [s('A', p1.id)], {});
    repo.upsertSlices(p2.id, [s('B', p2.id)], {});
    expect(repo.getAllSlices()).toHaveLength(2);
  });

  it('getSliceById handles composite IDs with UUID project IDs', () => {
    // UUID contains no colon; localId may contain colons — split on first only
    const p = repo.registerProject({ root: '/tmp/pG', name: 'pG', aidlc: 'v0.8', visible: true });
    // use a real UUID-shaped project id (p.id is already a UUID from registerProject)
    const localId = 'SLICE-M2:sub-A'; // local id contains a colon
    const slice: Slice = {
      id: `${p.id}:${localId}`, localId, projectId: p.id, title: 'composite',
      lifecycle: 'in-progress', lifecycleRaw: 'in-progress',
      currentStage: 'S3', nextHumanGate: null, components: [], branch: null,
      source: `/tmp/${p.id}/${localId}.md`, hasPendingGate: false,
    };
    repo.upsertSlices(p.id, [slice], {});
    const found = repo.getSliceById(`${p.id}:${localId}`);
    expect(found).not.toBeUndefined();
    expect(found!.localId).toBe(localId);
    expect(found!.projectId).toBe(p.id);
  });
});
