import { createHash } from 'node:crypto';
import type { InteractionPayload, Slice, Unit, ZoneDTO } from '@af/shared';
import type { EventBus } from '../events/bus.ts';
import type { Broker } from '../interactions/broker.ts';
import type { Repo } from '../store/repo.ts';
import { resolveAdapter } from '../adapters/registry.ts';
import { computeDiff, gateKey, type WorldDiff } from './diff.ts';
import { resolveZones, zonesOf } from './zones.ts';

interface Deps { bus: EventBus; broker: Broker; repo: Repo }

export class WorldModel {
  private lastHash = new Map<string, string>(); // projectId → hash
  /** projectId → units. In memory only: the watcher's initial refresh re-parses them on every boot. */
  private units = new Map<string, Unit[]>();
  /** projectId → zones. In memory only, same lifecycle as units — recomputed on every refresh. */
  private zones = new Map<string, ZoneDTO[]>();

  getUnits(projectId: string): Unit[] { return this.units.get(projectId) ?? []; }
  getAllUnits(): Unit[] { return [...this.units.values()].flat(); }

  getZones(projectId: string): ZoneDTO[] { return this.zones.get(projectId) ?? []; }
  getAllZones(): ZoneDTO[] { return [...this.zones.values()].flat(); }

  /** Publishes zones.updated when the project's zone list differs from what was last sent. */
  private publishZones(projectId: string, slices: Slice[]): void {
    const next = zonesOf(projectId, slices, this.deps.repo.listZoneAliases(projectId));
    if (JSON.stringify(next) === JSON.stringify(this.zones.get(projectId) ?? [])) return;
    this.zones.set(projectId, next);
    this.deps.bus.publish({ t: 'zones.updated', projectId, zones: next });
  }

  /**
   * An alias changed (HTTP): re-resolve cached slices without re-parsing (the parse hash would
   * skip). Runs on the same per-project chain as refreshProject (`this.inFlight`) so an alias
   * edit issued while a refresh is in flight is applied after that refresh lands, never
   * clobbered by it or racing it for the slices_cache row.
   */
  recomputeZones(projectId: string): Promise<void> {
    const prev = this.inFlight.get(projectId) ?? Promise.resolve();
    const run = prev.then(() => this.doRecomputeZones(projectId), () => this.doRecomputeZones(projectId));
    this.inFlight.set(projectId, run);
    const cleanup = () => { if (this.inFlight.get(projectId) === run) this.inFlight.delete(projectId); };
    run.then(cleanup, cleanup);
    return run;
  }

  private doRecomputeZones(projectId: string): void {
    const { repo, bus } = this.deps;
    const prev = repo.getSlicesByProject(projectId);
    const next = resolveZones(prev, repo.listZoneAliases(projectId));
    const changed = next.filter((s, i) => s !== prev[i]);
    if (changed.length) {
      repo.upsertSlices(projectId, next, {});
      for (const s of changed) bus.publish({ t: 'slice.updated', projectId, slice: s });
    }
    this.publishZones(projectId, next);
  }

  private inFlight = new Map<string, Promise<WorldDiff | void>>(); // projectId → tail of the refresh chain
  // projectId → (gateKey (sliceId::source) → payload.text), for gates answered while still
  // "current" (i.e. not yet closed by the adapter). Prevents re-raising the same gate on
  // every refresh once it's answered — see refreshProject's newGates filter below. Scoped
  // per project: gateKeys are only unique *within* a project (sliceId already embeds the
  // projectId, but two different projects' prune passes must never touch each other's
  // entries — see refreshProject's per-project prune).
  private handled = new Map<string, Map<string, string>>();

  constructor(private deps: Deps) {
    this.deps.bus.subscribe((e) => {
      if (e.t !== 'interaction.resolved' || e.interaction.kind !== 'gate' || e.interaction.status !== 'answered') return;
      const { sliceId, projectId } = e.interaction;
      if (!sliceId) return;
      const payload = e.interaction.payload as Extract<InteractionPayload, { kind: 'gate' }>;
      const key = gateKey({ sliceId, source: payload.source });
      const forProject = this.handled.get(projectId) ?? new Map<string, string>();
      forProject.set(key, payload.text);
      this.handled.set(projectId, forProject);

      // Clear hasPendingGate right away: refreshProject hash-skips until a file actually
      // changes, so the sidebar's ❓ must not wait on a refresh that may not come for a
      // while (or ever) just to reflect an answer that already happened.
      if (this.deps.broker.pending().some((p) => p.kind === 'gate' && p.sliceId === sliceId)) return; // another gate still pending on this slice
      const slices = this.deps.repo.getSlicesByProject(projectId);
      const idx = slices.findIndex((sl) => sl.id === sliceId && sl.hasPendingGate);
      if (idx < 0) return;
      const updated = { ...slices[idx], hasPendingGate: false };
      slices[idx] = updated;
      this.deps.repo.upsertSlices(projectId, slices, {});
      this.deps.bus.publish({ t: 'slice.updated', projectId, slice: updated });
    });
  }

  /**
   * The project stopped being watched (hidden): expire its pending gates, since nothing can
   * close them while unwatched, clear the slices' ❓, drop its units (no longer shown while
   * hidden), and forget the last hash so the next refresh (when shown again) re-diffs from
   * scratch and re-raises any still-present gate.
   */
  suspendProject(projectId: string): void {
    const { repo, bus, broker } = this.deps;
    this.lastHash.delete(projectId);
    const hadUnits = (this.units.get(projectId) ?? []).length > 0;
    this.units.delete(projectId);
    // M5: publish the clear too, not just the in-memory cache — otherwise a later re-show whose
    // freshly-parsed units also come back empty hash-skips against this now-missing cache entry
    // ([] === []) and never tells the UI, which keeps drawing the pre-hide unit shapes.
    if (hadUnits) bus.publish({ t: 'units.updated', projectId, units: [] });
    if (this.zones.delete(projectId)) bus.publish({ t: 'zones.updated', projectId, zones: [] });
    for (const { id } of broker.gateIndexForProject(projectId).values()) broker.expire(id);
    const slices = repo.getSlicesByProject(projectId);
    if (!slices.some((s) => s.hasPendingGate)) return;
    const cleared = slices.map((s) => ({ ...s, hasPendingGate: false }));
    repo.upsertSlices(projectId, cleared, {});
    slices.forEach((s, i) => { if (s.hasPendingGate) bus.publish({ t: 'slice.updated', projectId, slice: cleared[i] }); });
  }

  getSlices(projectId: string): Slice[] { return this.deps.repo.getSlicesByProject(projectId); }
  getSlice(sliceId: string): Slice | null { return this.deps.repo.getSliceById(sliceId) ?? null; }

  /**
   * Re-parses one project and applies the diff. Calls for the same project are serialized
   * (M2): the debounce, POST /api/projects' refreshOne and ProjectWatcher.start() can overlap,
   * and an older parse finishing after a newer one must not regress the state it applied.
   */
  refreshProject(projectId: string): Promise<WorldDiff> {
    const prev = this.inFlight.get(projectId) ?? Promise.resolve();
    const run = prev.then(() => this.doRefresh(projectId), () => this.doRefresh(projectId));
    this.inFlight.set(projectId, run);
    const cleanup = () => { if (this.inFlight.get(projectId) === run) this.inFlight.delete(projectId); };
    run.then(cleanup, cleanup);
    return run;
  }

  private async doRefresh(projectId: string): Promise<WorldDiff> {
    const empty: WorldDiff = { added: [], updated: [], removed: [], newGates: [], closedGateIds: [] };
    const { repo, bus, broker } = this.deps;

    const proj = repo.getProject(projectId);
    // Hide-vs-in-flight race: a refresh queued (debounce, POST /api/projects, watcher start)
    // before the project was hidden must not resurrect its slices/units/gates once it lands —
    // suspendProject() already cleared them, and hidden projects are never read back by the UI.
    if (!proj || proj.aidlc === 'none' || !proj.visible) return empty;

    const adapter = resolveAdapter(proj.aidlc);
    let parseResult: Awaited<ReturnType<typeof adapter.parseProject>>;
    try {
      parseResult = await adapter.parseProject(proj.root, projectId);
    } catch (err) {
      // SP1 §10: never throw out of the world model. Keep the previous cache as-is (no diff, no
      // gate closes) rather than treating a failed parse as "no slices", and say why.
      console.warn(`[world] parse failed for project ${projectId} (${proj.name}) at ${proj.root} [${proj.aidlc}]:`, err);
      return empty;
    }

    if (parseResult.meta) {
      const m = repo.setProjectMeta(projectId, parseResult.meta);
      if (m?.changed) bus.publish({ t: 'project.updated', project: m.project });
    }

    // Hash-skip: if nothing changed, do nothing
    const hash = hashResult(parseResult);
    if (this.lastHash.get(projectId) === hash) return empty;
    this.lastHash.set(projectId, hash);

    // Drop from this PROJECT's handled map any gate key no longer present in this refresh's
    // gate set, so a later re-occurrence of that same signal raises again instead of staying
    // suppressed. Scoped to `projectId` only — must never touch another project's entries.
    const handledForProject = this.handled.get(projectId) ?? new Map<string, string>();
    const nextGateKeys = new Set(parseResult.gates.map(gateKey));
    for (const key of handledForProject.keys()) if (!nextGateKeys.has(key)) handledForProject.delete(key);
    if (handledForProject.size) this.handled.set(projectId, handledForProject);
    else this.handled.delete(projectId);

    // No duplicate re-raise after answering, and no stuck ❓: gateIndexForProject only indexes
    // *pending* interactions, so an already-answered gate whose signal is still present looks
    // "new"/"active" to computeDiff and to the hasPendingGate derivation below on every
    // subsequent refresh. Treat it as inactive as long as its text is unchanged from what was
    // answered (a changed text is a genuinely new ask, and still raises/flags).
    const isActive = (g: { sliceId: string; source: string; text: string }) => handledForProject.get(gateKey(g)) !== g.text;
    const activeGates = parseResult.gates.filter(isActive);

    // Derive hasPendingGate from the active gate set, and diff on the FLAGGED slices (I2):
    // the cached rows carry the flag, so diffing raw adapter output (always false) would miss a
    // gate raised/cleared on an otherwise unchanged slice and report spurious updates while one
    // stays pending.
    const gatedSlices = new Set(activeGates.map((g) => g.sliceId));
    const zoned = resolveZones(parseResult.slices, repo.listZoneAliases(projectId));
    const nextWithFlag = zoned.map((s) => ({ ...s, hasPendingGate: gatedSlices.has(s.id) }));

    const prev = repo.getSlicesByProject(projectId);
    const prevGates = broker.gateIndexForProject(projectId);
    const diff = computeDiff(prev, nextWithFlag, prevGates, parseResult.gates);
    diff.newGates = diff.newGates.filter(isActive);

    // Persist
    repo.upsertSlices(projectId, nextWithFlag, {});
    this.publishZones(projectId, nextWithFlag);

    // Emit slice events
    for (const s of diff.added) bus.publish({ t: 'slice.added', projectId, slice: s });
    for (const s of diff.updated) bus.publish({ t: 'slice.updated', projectId, slice: s });
    for (const id of diff.removed) bus.publish({ t: 'slice.removed', projectId, sliceId: id });

    // Units have no cache table; publish the whole list for the project whenever it changes.
    const prevUnits = this.units.get(projectId) ?? [];
    if (JSON.stringify(prevUnits) !== JSON.stringify(parseResult.units)) {
      this.units.set(projectId, parseResult.units);
      bus.publish({ t: 'units.updated', projectId, units: parseResult.units });
    }

    // Reconcile gates via broker. Close first: a gate whose ask changed under the same key is
    // closed (stale) and re-raised with the new text (I3), and the inbox should never hold both.
    for (const id of diff.closedGateIds) broker.expire(id);
    for (const g of diff.newGates) {
      // Discard returned answer promise — broker's internal .catch() prevents unhandled rejection
      broker.request({
        projectId,
        sessionId: null,
        sliceId: g.sliceId,
        agentRef: null,
        payload: { kind: 'gate', text: g.text, options: g.options, source: g.source },
      });
    }

    return diff;
  }
}

function hashResult(r: { slices: unknown; units: unknown; gates: unknown }): string {
  // Sort the top-level keys for determinism, but do NOT pass them as a replacer
  // (replacer array is an allowlist — it would filter out nested properties).
  const ordered: Record<string, unknown> = {};
  for (const k of Object.keys(r).sort()) ordered[k] = (r as Record<string, unknown>)[k];
  const canonical = JSON.stringify(ordered);
  return createHash('sha256').update(canonical).digest('hex');
}
