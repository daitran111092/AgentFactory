import { readFile, stat } from 'node:fs/promises';
import { join, dirname, relative, sep } from 'node:path';
import type { Slice, GateSignal } from '@af/shared';
import type { AidlcAdapter, AdapterParseResult } from './types.ts';
import { readProjectMeta } from './v1/project.ts';
import { listDossiers, parseDossier, projectSlice } from './v1/dossier.ts';
import { listInteractionFiles, parseGateRequest } from './v1/interaction.ts';

export const v1Adapter: AidlcAdapter = {
  version: 'v1',
  async detect(root: string): Promise<boolean> {
    for (const rel of ['project-hub/.aidlc']) {
      try {
        const s = await stat(join(root, rel));
        if (s.isDirectory()) return true;
      } catch {
        /* ignore */
      }
    }
    return false;
  },
  async parseProject(root: string, projectId: string): Promise<AdapterParseResult> {
    const meta = await readProjectMeta(root);
    const dossiers: Slice[] = [];
    for (const d of await listDossiers(root)) {
      try {
        dossiers.push(parseDossier(await readFile(d.indexPath, 'utf8'), d.ctx, projectId));
      } catch (err) {
        // One bad file must not hide the rest of the project (spec map-v1 §3.5).
        console.warn(`[adapter v1] skipping ${d.indexPath}:`, err);
      }
    }
    // `source` is the secondary key so two dossiers that tie on localId (the very case this sort
    // exists to order deterministically for, see the disambiguation below) don't fall back to
    // readdir's unspecified enumeration order.
    dossiers.sort((a, b) => a.localId.localeCompare(b.localId, undefined, { numeric: true }) || a.source.localeCompare(b.source, undefined, { numeric: true }));

    // Two dossiers under different products can legitimately reuse the same work-item number
    // (real ALPHA-Hub has a `invoice-app/slices/SLICE-001` and a `notifications-app/slices/
    // SLICE-001`). Slice.id (`${projectId}:${localId}`) must stay globally unique — it's the PK
    // half of repo.upsertSlices' `slices_cache (project_id, slice_id)` row, so a collision here
    // makes the whole upsert transaction (and so refreshProject) fail for the entire project, not
    // just the duplicated dossier. `byOriginalId` groups the pre-rename dossiers by their parsed
    // localId; anything in a group of >1 gets re-keyed under its product (or kind, if unproducted)
    // — `title` is untouched, so the UI still shows the plain "SLICE-001 …" title either way.
    const byOriginalId = new Map<string, Slice[]>();
    for (const s of dossiers) (byOriginalId.get(s.localId) ?? byOriginalId.set(s.localId, []).get(s.localId)!).push(s);
    let finalSlices = dossiers.map((s) => {
      if (byOriginalId.get(s.localId)!.length <= 1) return s;
      const localId = `${s.productKey ?? s.kind}/${s.localId}`;
      return { ...s, localId, id: `${projectId}:${localId}` };
    });

    // Uniqueness pass 2: the productKey/kind rename above can itself still collide — e.g. a
    // dossier's `- **ID:**` field is free text and can be overridden to name another dossier's
    // folder id within the SAME product. Anything still colliding falls back to its own dossier
    // folder's path relative to project-hub/delivery/ (unique by construction — it's how
    // listDossiers found the folder), dropping the trailing index.md/plan.md filename.
    const byRenamedId = new Map<string, number>();
    for (const s of finalSlices) byRenamedId.set(s.localId, (byRenamedId.get(s.localId) ?? 0) + 1);
    const deliveryRoot = join(root, 'project-hub', 'delivery');
    let warnedFallback = false;
    finalSlices = finalSlices.map((s) => {
      if ((byRenamedId.get(s.localId) ?? 0) <= 1) return s;
      const localId = relative(deliveryRoot, dirname(s.source)).split(sep).join('/');
      if (!warnedFallback) {
        console.warn(`[adapter v1] localId "${s.localId}" still collides after the product/kind rename — falling back to dossier paths (e.g. ${localId})`);
        warnedFallback = true;
      }
      return { ...s, localId, id: `${projectId}:${localId}` };
    });

    // Re-key the same grouping to the (possibly renamed) final slices, so a gate ref naming the
    // shared original id can still resolve — ambiguously, to whichever dossier sorted first.
    const byOriginalIdFinal = new Map<string, Slice[]>();
    dossiers.forEach((s, i) => (byOriginalIdFinal.get(s.localId) ?? byOriginalIdFinal.set(s.localId, []).get(s.localId)!).push(finalSlices[i]));

    const known = new Set(finalSlices.map((s) => s.localId));
    const gates: GateSignal[] = [];
    for (const path of await listInteractionFiles(root)) {
      let g: ReturnType<typeof parseGateRequest> = null;
      try { g = parseGateRequest(await readFile(path, 'utf8'), path); } catch (err) { console.warn(`[adapter v1] skipping ${path}:`, err); }
      if (!g) continue;
      let target: string | undefined;
      for (const r of g.refs) {
        if (known.has(r)) { target = r; break; } // exact, unambiguous match (the common case)
        const group = byOriginalIdFinal.get(r);
        if (group?.length) {
          if (group.length > 1) console.warn(`[adapter v1] ambiguous ref ${r} in ${path} — attaching to ${group[0].localId}`);
          target = group[0].localId;
          break;
        }
      }
      gates.push({ sliceId: `${projectId}:${target ?? '~project'}`, text: g.text, options: g.options, source: g.path });
    }
    return { slices: [projectSlice(projectId, root), ...finalSlices], units: [], gates, meta };
  },
  watchPaths(root: string): string[] {
    const hub = join(root, 'project-hub');
    return [join(hub, 'delivery'), join(hub, '.aidlc', 'audit', 'interactions'), join(hub, 'project.md'), join(hub, '.aidlc', 'project.md')];
  },
};
