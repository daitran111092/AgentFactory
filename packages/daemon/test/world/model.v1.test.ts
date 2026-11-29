import { describe, it, expect, beforeEach } from 'vitest';
import { cpSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppEventBody } from '@af/shared';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';
import { EventBus } from '../../src/events/bus.ts';
import { Broker } from '../../src/interactions/broker.ts';
import { WorldModel } from '../../src/world/model.ts';
import { tmpDir } from '../helpers.ts';

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'hub-v1');
const DUP = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'hub-v1-dup');
let repo: Repo, bus: EventBus, broker: Broker, world: WorldModel, root: string, pid: string, events: AppEventBody[];

beforeEach(() => {
  repo = new Repo(openDb(':memory:')); bus = new EventBus(repo); broker = new Broker(repo, bus);
  world = new WorldModel({ bus, broker, repo });
  root = tmpDir('af-hub-'); cpSync(HUB, root, { recursive: true });
  pid = repo.registerProject({ root, aidlc: 'v1' }).id;
  events = []; bus.subscribe((e) => events.push(e));
});

describe('WorldModel — v1', () => {
  it('stores project meta, resolves zones and publishes zones.updated', async () => {
    await world.refreshProject(pid);
    expect(repo.getProject(pid)).toMatchObject({ hubIdHint: 'ALPHA', operatingModel: 'continuous' });
    expect(events.some((e) => e.t === 'project.updated')).toBe(true);
    expect(world.getZones(pid).map((z) => z.key)).toEqual(['~unzoned', 'core-platform', 'sales-core']);
    expect(events.filter((e) => e.t === 'zones.updated')).toHaveLength(1);
    expect(repo.getSliceById(`${pid}:SLICE-010`)!.zoneKey).toBe('sales-core');
    expect(repo.getSliceById(`${pid}:~project`)!.zoneKey).toBe('~hub');
  });

  it('raises v1 gates on their slices', async () => {
    await world.refreshProject(pid);
    const gates = broker.pending().filter((i) => i.kind === 'gate');
    expect(gates.map((g) => g.sliceId).sort()).toEqual([`${pid}:SLICE-010`, `${pid}:~project`]);
    expect(repo.getSliceById(`${pid}:SLICE-010`)!.hasPendingGate).toBe(true);
  });

  it('recomputeZones applies a new alias without a re-parse', async () => {
    await world.refreshProject(pid);
    events = [];
    repo.setZoneAlias(pid, { rawKey: 'core-platform', zoneKey: 'sales-core', label: 'SALES' });
    await world.recomputeZones(pid);
    expect(world.getZones(pid).map((z) => [z.key, z.label])).toEqual([['~unzoned', 'Chưa phân zone'], ['sales-core', 'SALES']]);
    expect(events.some((e) => e.t === 'slice.updated' && e.slice.localId === 'CR-002' && e.slice.zoneKey === 'sales-core')).toBe(true);
    expect(events.some((e) => e.t === 'zones.updated')).toBe(true);
  });

  it('recomputeZones issued while a refresh is in flight runs on the serialized chain and lands after it', async () => {
    repo.setZoneAlias(pid, { rawKey: 'core-platform', zoneKey: 'sales-core', label: 'SALES' });
    const order: string[] = [];
    const refresh = world.refreshProject(pid).then((r) => { order.push('refresh'); return r; }); // started, not awaited: still in flight
    const recompute = world.recomputeZones(pid).then(() => order.push('recompute')); // queued on the same per-project chain
    await Promise.all([refresh, recompute]);
    // recomputeZones must settle AFTER the refresh that was already in flight when it was
    // issued — not race it for the slices_cache row.
    expect(order).toEqual(['refresh', 'recompute']);
    expect(world.getZones(pid).map((z) => [z.key, z.label])).toEqual([['~unzoned', 'Chưa phân zone'], ['sales-core', 'SALES']]);
    expect(repo.getSliceById(`${pid}:CR-002`)!.zoneKey).toBe('sales-core');
  });

  it('alias survives a re-parse', async () => {
    repo.setZoneAlias(pid, { rawKey: 'sales-core', zoneKey: 'sales-core', label: 'SALES' });
    await world.refreshProject(pid);
    const f = join(root, 'project-hub', 'delivery', 'slices', 'SLICE-012', 'index.md');
    writeFileSync(f, readFileSync(f, 'utf8').replace('- **Status:** ready', '- **Product:** sales-core\n- **Status:** ready'));
    await world.refreshProject(pid);
    expect(repo.getSliceById(`${pid}:SLICE-012`)!.zoneKey).toBe('sales-core');
    expect(world.getZones(pid).map((z) => z.label)).toEqual(['core-platform', 'SALES']); // ~unzoned emptied ⇒ gone
  });

  it('answered v1 gate is not re-raised until its INT closes', async () => {
    await world.refreshProject(pid);
    const g = broker.pending().find((i) => i.kind === 'gate' && i.sliceId === `${pid}:SLICE-010`)!;
    broker.answer(g.id, { kind: 'gate', choice: 'Approve' });
    const intFile = join(root, 'project-hub', '.aidlc', 'audit', 'interactions', '2026-09', 'INT-0107-slice010-asset-type.md');
    writeFileSync(intFile, readFileSync(intFile, 'utf8') + '\n'); // touch, still Open
    await world.refreshProject(pid);
    expect(broker.pending().some((i) => i.sliceId === `${pid}:SLICE-010`)).toBe(false);
    writeFileSync(intFile, readFileSync(intFile, 'utf8').replace('- **Status:** Open', '- **Status:** Answered'));
    await world.refreshProject(pid);
    expect(broker.pending().some((i) => i.sliceId === `${pid}:SLICE-010`)).toBe(false);
  });

  it('two dossiers sharing a work-item id no longer break the whole project\'s refresh (fix round 1)', async () => {
    // Before the fix: two dossiers with the same localId ('SLICE-001', one under invoice-app/, one
    // under notifications-app/) both insert with the same slices_cache PK (project_id,
    // slice_id), so upsertSlices' second INSERT throws inside its own transaction, ROLLBACK runs,
    // and refreshProject (which awaits upsertSlices before doing anything else observable) throws
    // — the real ALPHA-Hub project would never refresh at all, not even show its OTHER slices.
    const dupRoot = tmpDir('af-hub-dup-');
    cpSync(DUP, dupRoot, { recursive: true });
    const dupId = repo.registerProject({ root: dupRoot, aidlc: 'v1' }).id;
    await expect(world.refreshProject(dupId)).resolves.toBeDefined();
    const slices = repo.getSlicesByProject(dupId);
    expect(slices.map((s) => s.localId).sort()).toEqual(['invoice-app/SLICE-001', 'notifications-app/SLICE-001', '~project']);
    expect(repo.getSliceById(`${dupId}:invoice-app/SLICE-001`)).toBeDefined();
    expect(repo.getSliceById(`${dupId}:notifications-app/SLICE-001`)).toBeDefined();
  });

  it('item 3: a same-product id collision that survives the rename still leaves refreshProject succeeding with distinct ids', async () => {
    const sameProductRoot = tmpDir('af-hub-same-product-');
    const base = join(sameProductRoot, 'project-hub', 'delivery', 'sales-core', 'slices');
    mkdirSync(join(base, 'SLICE-001'), { recursive: true });
    writeFileSync(join(base, 'SLICE-001', 'index.md'), '# Dossier — SLICE-001 · First\n\n- **ID:** SLICE-001\n');
    mkdirSync(join(base, 'SLICE-002'), { recursive: true });
    writeFileSync(join(base, 'SLICE-002', 'index.md'), '# Dossier — SLICE-002 · Second\n\n- **ID:** SLICE-001\n');
    const sameProductId = repo.registerProject({ root: sameProductRoot, aidlc: 'v1' }).id;
    await expect(world.refreshProject(sameProductId)).resolves.toBeDefined();
    const slices = repo.getSlicesByProject(sameProductId).map((s) => s.localId).sort();
    expect(slices).toEqual(['sales-core/slices/SLICE-001', 'sales-core/slices/SLICE-002', '~project']);
  });
});
