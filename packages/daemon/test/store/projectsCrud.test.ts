import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';

let repo: Repo;
beforeEach(() => { repo = new Repo(openDb(':memory:')); });

describe('projects CRUD', () => {
  it('registerProject creates then returns the same on repeat', () => {
    const a = repo.registerProject({ root: '/tmp/p', name: 'p', visible: true });
    const b = repo.registerProject({ root: '/tmp/p', name: 'p' });
    expect(b.id).toBe(a.id);
    expect(b.visible).toBe(true); // second call omitted visible, keeps existing
  });

  it('updateProject toggles visible', () => {
    const p = repo.registerProject({ root: '/tmp/p3', name: 'p3', visible: true });
    const updated = repo.updateProject(p.id, { visible: false });
    expect(updated).not.toBeUndefined();
    expect(updated!.visible).toBe(false);
    expect(repo.listVisibleProjects()).toEqual([]);
  });

  it('getProjectByRoot finds existing', () => {
    const p = repo.registerProject({ root: '/tmp/p4', name: 'p4', visible: true });
    expect(repo.getProjectByRoot('/tmp/p4')!.id).toBe(p.id);
    expect(repo.getProjectByRoot('/tmp/none')).toBeUndefined();
  });

  it('registerProject with visible=false toggles from existing default true', () => {
    // first create with default visible (true)
    const a = repo.registerProject({ root: '/tmp/p5', name: 'p5' });
    expect(a.visible).toBe(true);
    // calling again with visible=false should apply the change via updateProject
    const b = repo.registerProject({ root: '/tmp/p5', name: 'p5', visible: false });
    expect(b.id).toBe(a.id);
    expect(b.visible).toBe(false);
    expect(repo.listVisibleProjects()).toEqual([]);
  });

  it('updateProject returns undefined for missing id', () => {
    const result = repo.updateProject('non-existent-id', { visible: false });
    expect(result).toBeUndefined();
  });

  it('listVisibleProjects only returns visible projects', () => {
    repo.registerProject({ root: '/tmp/pVis', name: 'visible', visible: true });
    repo.registerProject({ root: '/tmp/pHid', name: 'hidden', visible: false });
    const visible = repo.listVisibleProjects();
    expect(visible).toHaveLength(1);
    expect(visible[0].name).toBe('visible');
  });

  it('original upsertProject(root) still works', () => {
    const p = repo.upsertProject('/tmp/legacy');
    expect(p.visible).toBe(true);
    const p2 = repo.upsertProject('/tmp/legacy');
    expect(p2.id).toBe(p.id);
  });
});
