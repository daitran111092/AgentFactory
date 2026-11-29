import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';
import { tmpDir } from '../helpers.ts';

const mk = () => new Repo(openDb(':memory:'));

describe('repo — hub fields', () => {
  it('new projects carry empty hub fields', () => {
    const p = mk().registerProject({ root: '/k', aidlc: 'v1' });
    expect(p).toMatchObject({ hubName: null, hubIconVersion: null, hubIdHint: null, hubPrompted: false, operatingModel: null });
  });

  it('updates hub name, prompted flag and icon', () => {
    const r = mk();
    const p = r.registerProject({ root: '/k', aidlc: 'v1' });
    expect(r.updateProjectHub(p.id, { hubName: 'ALPHA', hubPrompted: true })).toMatchObject({ hubName: 'ALPHA', hubPrompted: true });
    expect(r.updateProjectHub(p.id, { hubIcon: { file: 'x.png', version: '42' } })).toMatchObject({ hubIconVersion: '42', hubName: 'ALPHA' });
    expect(r.getHubIconFile(p.id)).toBe('x.png');
    expect(r.updateProjectHub(p.id, { hubIcon: null, hubName: null })).toMatchObject({ hubIconVersion: null, hubName: null });
    expect(r.updateProjectHub('nope', { hubName: 'x' })).toBeUndefined();
  });

  it('setProjectMeta reports whether anything changed', () => {
    const r = mk();
    const p = r.registerProject({ root: '/k', aidlc: 'v1' });
    expect(r.setProjectMeta(p.id, { hubIdHint: 'ALPHA', operatingModel: 'continuous' })).toMatchObject({ changed: true, project: { hubIdHint: 'ALPHA', operatingModel: 'continuous' } });
    expect(r.setProjectMeta(p.id, { hubIdHint: 'ALPHA', operatingModel: 'continuous' })!.changed).toBe(false);
  });

  it('migrates an existing projects table without the new columns', () => {
    const file = join(tmpDir(), 'old.db');
    const old = new DatabaseSync(file);
    old.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, root TEXT NOT NULL UNIQUE, name TEXT NOT NULL, aidlc TEXT NOT NULL DEFAULT 'none', visible INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL)");
    old.exec("INSERT INTO projects VALUES ('P', '/k', 'k', 'v1', 1, 'x')");
    old.close();
    expect(new Repo(openDb(file)).getProject('P')).toMatchObject({ hubName: null, hubPrompted: false });
  });

  it('upsertProject returns hub fields', () => {
    const r = mk();
    const p = r.upsertProject('/new');
    expect(p).toMatchObject({ hubName: null, hubPrompted: false, hubIconVersion: null, hubIdHint: null, operatingModel: null });
  });

  it('updateProject preserves hub fields', () => {
    const r = mk();
    const p = r.registerProject({ root: '/k', aidlc: 'v1' });
    r.updateProjectHub(p.id, { hubName: 'ALPHA' });
    const updated = r.updateProject(p.id, { visible: false });
    expect(updated).toMatchObject({ hubName: 'ALPHA', hubPrompted: false, hubIconVersion: null, hubIdHint: null, operatingModel: null, visible: false });
  });
});

describe('repo — zone aliases', () => {
  it('upserts, lists and deletes aliases per project', () => {
    const r = mk();
    r.setZoneAlias('P', { rawKey: 'invoice-app', zoneKey: 'invoice-app', label: 'Invoice' });
    r.setZoneAlias('P', { rawKey: 'notifications-app', zoneKey: 'invoice-app', label: 'Invoice' });
    r.setZoneAlias('P', { rawKey: 'invoice-app', zoneKey: 'invoice-app', label: 'Invoice' });
    r.setZoneAlias('Q', { rawKey: 'x', zoneKey: 'x', label: null });
    expect(r.listZoneAliases('P')).toEqual([
      { rawKey: 'invoice-app', zoneKey: 'invoice-app', label: 'Invoice' },
      { rawKey: 'notifications-app', zoneKey: 'invoice-app', label: 'Invoice' },
    ]);
    r.deleteZoneAlias('P', 'notifications-app');
    expect(r.listZoneAliases('P').map((a) => a.rawKey)).toEqual(['invoice-app']);
  });
});
