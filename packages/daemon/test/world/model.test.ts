import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';
import { EventBus } from '../../src/events/bus.ts';
import { Broker } from '../../src/interactions/broker.ts';
import { WorldModel } from '../../src/world/model.ts';
import { v08Adapter } from '../../src/adapters/v08.ts';

function writeState(root: string, md: string) {
  const dir = join(root, 'aidlc-docs');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'aidlc-state.md'), md);
}

let root: string;
let world: WorldModel;
let bus: EventBus;
let broker: Broker;
let repo: Repo;
let projectId: string;

beforeEach(() => {
  const db = openDb(':memory:');
  repo = new Repo(db);
  bus = new EventBus(repo);
  broker = new Broker(repo, bus);
  root = mkdtempSync(join(tmpdir(), 'af-wm-'));
  const p = repo.registerProject({ root, name: 'x', aidlc: 'v0.8', visible: true });
  projectId = p.id;
  world = new WorldModel({ bus, broker, repo });
});

describe('WorldModel.refreshProject', () => {
  it('populates slices from empty on first run', async () => {
    writeState(root, `
- **ID:** SLICE-main
- **Lifecycle state:** in-progress
`);
    const diff = await world.refreshProject(projectId);
    expect(diff.added).toHaveLength(1);
    expect(world.getSlices(projectId)).toHaveLength(1);
  });

  it('detects updated lifecycle and emits slice.updated', async () => {
    writeState(root, `- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n`);
    await world.refreshProject(projectId);
    const seen: string[] = [];
    bus.subscribe((e) => { if (e.t.startsWith('slice.')) seen.push(e.t); });
    writeState(root, `- **ID:** SLICE-main\n- **Lifecycle state:** done\n`);
    await world.refreshProject(projectId);
    expect(seen).toContain('slice.updated');
  });

  it('removes all slices when state file vanishes', async () => {
    writeState(root, `- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n`);
    await world.refreshProject(projectId);
    rmSync(join(root, 'aidlc-docs'), { recursive: true, force: true });
    const diff = await world.refreshProject(projectId);
    expect(diff.removed).toEqual([`${projectId}:SLICE-main`]);
    expect(world.getSlices(projectId)).toEqual([]);
  });

  it('marks previously raised gate as stale when adapter no longer reports it', async () => {
    writeState(root, `
## Current position
| Phase | Current Stage | Status | Awaiting |
|-------|---------------|--------|----------|
| inception | S3 | awaiting-approval | affinity |
- **ID:** SLICE-main
- **Lifecycle state:** in-progress
- **Next human gate:** affinity
`);
    await world.refreshProject(projectId);
    const inbox1 = broker.pending();
    expect(inbox1).toHaveLength(1);
    writeState(root, `- **ID:** SLICE-main\n- **Lifecycle state:** done\n`);
    await world.refreshProject(projectId);
    expect(broker.pending()).toEqual([]);
  });

  it('skips diff when hash unchanged (no events fired)', async () => {
    writeState(root, `- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n`);
    await world.refreshProject(projectId);
    const seen: string[] = [];
    bus.subscribe((e) => { if (e.t.startsWith('slice.') || e.t === 'project.updated') seen.push(e.t); });
    await world.refreshProject(projectId);
    expect(seen).toEqual([]);
  });

  describe('no duplicate re-raise after answering a gate', () => {
    const gateState = `
## Current position
| Phase | Current Stage | Status | Awaiting |
|-------|---------------|--------|----------|
| inception | S3 | awaiting-approval | affinity |
- **ID:** SLICE-main
- **Lifecycle state:** in-progress
- **Next human gate:** affinity
`;

    it('does not re-raise the same gate signal after it was answered, on an unrelated file change', async () => {
      writeState(root, gateState);
      await world.refreshProject(projectId);
      const pending1 = broker.pending();
      expect(pending1).toHaveLength(1);
      broker.answer(pending1[0].id, { kind: 'gate', choice: 'approve' });
      expect(broker.pending()).toEqual([]);

      // Unrelated change: adds a construction unit, which changes the parse-result hash,
      // while the gate's sliceId+source+text stay exactly the same.
      mkdirSync(join(root, 'aidlc-docs', 'construction', 'UNIT-1'), { recursive: true });
      const raised: string[] = [];
      bus.subscribe((e) => { if (e.t === 'interaction.raised') raised.push(e.t); });
      const diff = await world.refreshProject(projectId);
      expect(raised).toEqual([]);
      expect(diff.newGates).toEqual([]);
      expect(broker.pending()).toEqual([]);
    });

    it('re-raises the gate once its signal disappears and then reappears with the same text', async () => {
      writeState(root, gateState);
      await world.refreshProject(projectId);
      const pending1 = broker.pending();
      broker.answer(pending1[0].id, { kind: 'gate', choice: 'approve' });

      // Signal disappears entirely.
      writeState(root, `- **ID:** SLICE-main\n- **Lifecycle state:** done\n`);
      await world.refreshProject(projectId);
      expect(broker.pending()).toEqual([]);

      // Signal reappears, same sliceId/source/text as before.
      writeState(root, gateState);
      await world.refreshProject(projectId);
      expect(broker.pending()).toHaveLength(1);
    });

    it('scopes the dedupe per project: refreshing an unrelated project B must not wipe project A\'s answered-gate record', async () => {
      const rootB = mkdtempSync(join(tmpdir(), 'af-wm-'));
      const pB = repo.registerProject({ root: rootB, name: 'y', aidlc: 'v0.8', visible: true });

      // Project A: raise and answer its gate.
      writeState(root, gateState);
      await world.refreshProject(projectId);
      const [gateA] = broker.pending();
      expect(gateA).toBeDefined();
      broker.answer(gateA.id, { kind: 'gate', choice: 'approve' });
      expect(broker.pending()).toEqual([]);

      // Project B: a plain refresh with no gate of its own. Under the (buggy) global handled
      // map, this project's empty gate set would prune away EVERY handled key, project A's
      // included — because the prune loop iterated the whole map instead of just B's slice.
      writeState(rootB, `- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n`);
      await world.refreshProject(pB.id);

      // Project A: an unrelated change (same gate signal/text still present) must still be
      // suppressed — proving B's refresh didn't wipe A's handled entry.
      mkdirSync(join(root, 'aidlc-docs', 'construction', 'UNIT-1'), { recursive: true });
      const raised: string[] = [];
      bus.subscribe((e) => { if (e.t === 'interaction.raised') raised.push(e.t); });
      await world.refreshProject(projectId);
      expect(raised).toEqual([]);
      expect(broker.pending()).toEqual([]);

      rmSync(rootB, { recursive: true, force: true });
    });
  });

  describe('clears hasPendingGate immediately on answer (not only on the next refresh)', () => {
    const gateState = `
## Current position
| Phase | Current Stage | Status | Awaiting |
|-------|---------------|--------|----------|
| inception | S3 | awaiting-approval | affinity |
- **ID:** SLICE-main
- **Lifecycle state:** in-progress
- **Next human gate:** affinity
`;

    it('flips hasPendingGate to false and emits slice.updated as soon as the gate is answered', async () => {
      writeState(root, gateState);
      await world.refreshProject(projectId);
      expect(world.getSlices(projectId)[0]).toMatchObject({ hasPendingGate: true });

      const updates: unknown[] = [];
      bus.subscribe((e) => { if (e.t === 'slice.updated') updates.push(e.slice); });

      const [gate] = broker.pending();
      broker.answer(gate.id, { kind: 'gate', choice: 'approve' });

      // No refreshProject call in between — hash-skip would otherwise leave this stale
      // until some unrelated file change bumps the hash.
      expect(world.getSlices(projectId)[0]).toMatchObject({ hasPendingGate: false });
      expect(updates).toEqual([expect.objectContaining({ id: `${projectId}:SLICE-main`, hasPendingGate: false })]);
    });

    it('leaves hasPendingGate true if another gate is still pending on the same slice', async () => {
      writeState(root, gateState);
      await world.refreshProject(projectId);
      const [gate] = broker.pending();
      // A second, unrelated pending gate on the same slice (e.g. a manually-raised one).
      broker.request({ projectId, sessionId: null, sliceId: `${projectId}:SLICE-main`, agentRef: null,
        payload: { kind: 'gate', text: 'another ask', options: ['approve', 'reject'], source: 'other' } });

      broker.answer(gate.id, { kind: 'gate', choice: 'approve' });

      expect(world.getSlices(projectId)[0]).toMatchObject({ hasPendingGate: true });
    });
  });
});

describe('final-review fixes', () => {
  const posOnly = (status: string, awaiting = '') => `
## Current position
| Phase | Current Stage | Status | Awaiting |
|-------|---------------|--------|----------|
| inception | S3 | ${status} | ${awaiting} |

- **ID:** SLICE-main
- **Lifecycle state:** in-progress
`;
  const sliceEvents = () => {
    const seen: Array<{ t: string; hasPendingGate?: boolean }> = [];
    bus.subscribe((e) => {
      if (e.t === 'slice.updated' || e.t === 'slice.added') seen.push({ t: e.t, hasPendingGate: e.slice.hasPendingGate });
    });
    return seen;
  };

  it('I2: a gate raised by a Status-only change emits slice.updated with hasPendingGate:true', async () => {
    writeState(root, posOnly('active'));
    await world.refreshProject(projectId);
    const seen = sliceEvents();
    writeState(root, posOnly('awaiting-approval', 'Approve S3'));
    await world.refreshProject(projectId);
    expect(broker.pending()).toHaveLength(1);
    expect(seen).toEqual([{ t: 'slice.updated', hasPendingGate: true }]);
  });

  it('I2: a gate cleared on an otherwise unchanged slice emits slice.updated with hasPendingGate:false', async () => {
    writeState(root, posOnly('awaiting-approval', 'Approve S3'));
    await world.refreshProject(projectId);
    const seen = sliceEvents();
    writeState(root, posOnly('active'));
    await world.refreshProject(projectId);
    expect(broker.pending()).toEqual([]);
    expect(seen).toEqual([{ t: 'slice.updated', hasPendingGate: false }]);
  });

  it('I2: no spurious slice.updated while a gate stays pending and only an unrelated part changes', async () => {
    writeState(root, posOnly('awaiting-approval', 'Approve S3'));
    await world.refreshProject(projectId);
    const seen = sliceEvents();
    mkdirSync(join(root, 'aidlc-docs', 'construction', 'UNIT-1'), { recursive: true }); // hash changes, slice doesn't
    await world.refreshProject(projectId);
    expect(seen).toEqual([]);
  });

  it('I3: a pending gate whose ask text changes is replaced (old stale, new pending with the new text)', async () => {
    writeState(root, posOnly('awaiting-approval', 'Approve S3'));
    await world.refreshProject(projectId);
    const [old] = broker.pending();
    expect(old.payload).toMatchObject({ text: 'Approve S3' });
    writeState(root, posOnly('awaiting-approval', 'Approve S4'));
    await world.refreshProject(projectId);
    expect(repo.getInteraction(old.id)?.status).toBe('stale');
    const now = broker.pending();
    expect(now).toHaveLength(1);
    expect(now[0].payload).toMatchObject({ text: 'Approve S4' });
    expect(world.getSlices(projectId)[0].hasPendingGate).toBe(true);
  });

  it('M1: a parse error is logged with project + root, does not throw, and keeps the previous slices', async () => {
    writeState(root, posOnly('awaiting-approval', 'Approve S3'));
    await world.refreshProject(projectId);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const spy = vi.spyOn(v08Adapter, 'parseProject').mockRejectedValueOnce(new Error('boom'));
    try {
      await expect(world.refreshProject(projectId)).resolves.toBeDefined();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(projectId), expect.anything());
      expect(warn.mock.calls[0][0]).toContain(root);
      expect(world.getSlices(projectId)).toHaveLength(1);
      expect(broker.pending()).toHaveLength(1); // gate not closed by a failed parse
    } finally { spy.mockRestore(); warn.mockRestore(); }
  });

  it('M2: concurrent refreshes of one project apply in call order (an older slow parse cannot win)', async () => {
    writeState(root, `- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n`);
    const real = v08Adapter.parseProject.bind(v08Adapter);
    let first = true;
    const spy = vi.spyOn(v08Adapter, 'parseProject').mockImplementation(async (r, id) => {
      const res = await real(r, id);
      if (first) { first = false; await new Promise((ok) => setTimeout(ok, 60)); }
      return res;
    });
    try {
      const a = world.refreshProject(projectId);             // parses "in-progress", then stalls
      await new Promise((ok) => setTimeout(ok, 10));
      writeState(root, `- **ID:** SLICE-main\n- **Lifecycle state:** done\n`);
      const b = world.refreshProject(projectId);             // must parse after a finished
      await Promise.all([a, b]);
      expect(world.getSlices(projectId)[0].lifecycle).toBe('done');
    } finally { spy.mockRestore(); }
  });
});

describe('WorldModel units', () => {
  it('publishes units.updated when UNIT-* folders change and exposes them', async () => {
    writeState(root, `- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n`);
    mkdirSync(join(root, 'aidlc-docs', 'construction', 'UNIT-A'), { recursive: true });
    const seen: { units: { title: string }[] }[] = [];
    bus.subscribe((e) => { if (e.t === 'units.updated') seen.push(e); });

    await world.refreshProject(projectId);
    expect(seen).toHaveLength(1);
    expect(seen[0].units.map((u) => u.title)).toEqual(['UNIT-A']);
    expect(world.getAllUnits()).toHaveLength(1);

    mkdirSync(join(root, 'aidlc-docs', 'construction', 'UNIT-B'), { recursive: true });
    await world.refreshProject(projectId);
    expect(seen).toHaveLength(2);
    expect(world.getUnits(projectId).map((u) => u.title).sort()).toEqual(['UNIT-A', 'UNIT-B']);
  });

  it('does not publish units.updated for a project without units', async () => {
    writeState(root, `- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n`);
    const seen: string[] = [];
    bus.subscribe((e) => { if (e.t === 'units.updated') seen.push(e.t); });
    await world.refreshProject(projectId);
    expect(seen).toEqual([]);
    expect(world.getUnits(projectId)).toEqual([]);
  });

  it('R1: suspendProject also deletes that project\'s units (hidden project shows no units)', async () => {
    writeState(root, `- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n`);
    mkdirSync(join(root, 'aidlc-docs', 'construction', 'UNIT-A'), { recursive: true });
    await world.refreshProject(projectId);
    expect(world.getUnits(projectId)).toHaveLength(1);

    world.suspendProject(projectId);
    expect(world.getUnits(projectId)).toEqual([]);
    expect(world.getAllUnits()).toEqual([]);
  });

  it('M5: suspendProject publishes units: [] so the UI drops its stale list right away, not just clearing the in-memory cache silently', async () => {
    writeState(root, `- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n`);
    mkdirSync(join(root, 'aidlc-docs', 'construction', 'UNIT-A'), { recursive: true });
    await world.refreshProject(projectId);
    expect(world.getUnits(projectId)).toHaveLength(1);

    const seen: { units: { title: string }[] }[] = [];
    bus.subscribe((e) => { if (e.t === 'units.updated') seen.push(e); });
    world.suspendProject(projectId);

    expect(seen).toHaveLength(1);
    expect(seen[0].units).toEqual([]);
  });

  it('M5: suspendProject does not publish units.updated for a project that already had none', async () => {
    writeState(root, `- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n`);
    await world.refreshProject(projectId); // no UNIT-* folders
    expect(world.getUnits(projectId)).toEqual([]);

    const seen: string[] = [];
    bus.subscribe((e) => { if (e.t === 'units.updated') seen.push(e.t); });
    world.suspendProject(projectId);
    expect(seen).toEqual([]);
  });

  it('R2: doRefresh skips (no diff, no units change) when the project is not visible (hide-vs-in-flight race)', async () => {
    writeState(root, `- **ID:** SLICE-main\n- **Lifecycle state:** in-progress\n`);
    mkdirSync(join(root, 'aidlc-docs', 'construction', 'UNIT-A'), { recursive: true });
    await world.refreshProject(projectId);
    expect(world.getSlices(projectId)).toHaveLength(1);
    expect(world.getUnits(projectId)).toHaveLength(1);

    // Project gets hidden while a refresh (e.g. an in-flight watcher debounce) is still racing in.
    repo.updateProject(projectId, { visible: false });
    writeState(root, `- **ID:** SLICE-main\n- **Lifecycle state:** done\n`);
    const seen: string[] = [];
    bus.subscribe((e) => { if (e.t.startsWith('slice.') || e.t === 'units.updated') seen.push(e.t); });
    const diff = await world.refreshProject(projectId);

    expect(diff).toEqual({ added: [], updated: [], removed: [], newGates: [], closedGateIds: [] });
    expect(seen).toEqual([]);
    // Cache untouched by the skipped refresh — still reflects the pre-hide state.
    expect(world.getSlices(projectId)[0].lifecycle).toBe('in-progress');
    expect(world.getUnits(projectId)).toHaveLength(1);
  });
});
