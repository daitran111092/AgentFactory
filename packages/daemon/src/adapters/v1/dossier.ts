import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DossierGate, Lifecycle, Slice, StageCode, WorkItemKind } from '@af/shared';
import { PROJECT_SLICE } from '@af/shared';
import { firstToken, parseKeyValueList, stripMarkdown } from '../parseUtils.ts';
import { stageFrom } from '../v08.ts';

export const WORK_ITEM_ID = /^(SLICE|CR|BASE|HOTFIX|CUTOVER|DATA-MIG)-\d+$/;
export const KIND_FOLDERS: Record<string, WorkItemKind> = {
  slices: 'slice', baselines: 'base', 'change-requests': 'cr', hotfixes: 'hotfix', cutovers: 'cutover', 'data-migrations': 'data-migration',
};
const LIFECYCLES: readonly Lifecycle[] = ['discovery', 'ready', 'in-progress', 'verify', 'done', 'blocked', 'cancelled'];
/** Gate name (dossier table, AI-DLC §7) → the stage it closes. Technical Done closes S14a–c, so an
 *  open one means the slice is still in S14 (S15 Build comes after it). */
const GATE_STAGE: [RegExp, StageCode][] = [[/delivery scope|ready/i, 'S9'], [/technical design/i, 'S10'], [/technical done/i, 'S14']];

export interface DossierCtx { path: string; folderId: string; kind: WorkItemKind; productFolder: string | null; files: Set<string>; codeMd: string | null }

/** Stage precedence (spec map-v1 §3.3): Scope / Stage S-code → first open gate row → files present → null.
 *  First, not last: the dossier template pre-fills every gate row as Open, so the earliest open gate is
 *  the one the slice is actually waiting on. */
export function inferStage(scopeStage: string, gates: DossierGate[], files: Set<string>): StageCode | null {
  const explicit = /\bS\d{1,2}[abc]?\b/i.test(scopeStage) ? stageFrom(scopeStage) : null;
  if (explicit) return explicit;
  const open = gates.find((g) => g.open);
  if (open) for (const [re, code] of GATE_STAGE) if (re.test(open.name)) return code;
  if (files.has('verification.md')) return 'S14c';
  if (files.has('code.md')) return 'S14a';
  if (files.has('design.md')) return 'S10';
  return null;
}

function section(md: string, heading: RegExp): string {
  const lines = md.split('\n');
  const i = lines.findIndex((l) => /^##\s/.test(l) && heading.test(l));
  if (i < 0) return '';
  const j = lines.findIndex((l, k) => k > i && /^##\s/.test(l));
  return lines.slice(i + 1, j < 0 ? undefined : j).join('\n');
}

export function parseGatesTable(md: string): DossierGate[] {
  const out: DossierGate[] = [];
  for (const line of section(md, /Gates and approvals/i).split('\n')) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => stripMarkdown(c));
    if (cells.length < 3 || /^-+$/.test(cells[0].replace(/:/g, '')) || /^gate$/i.test(cells[0])) continue;
    const int = cells[1].match(/INT-\d+/)?.[0] ?? null;
    const appr = cells[2].match(/APPR-\d+/)?.[0] ?? null;
    // Open = an explicit "Open" marker in the APPR cell, or no APPR-NN id yet AND the row isn't
    // saying the gate doesn't apply (n/a / not applicable / không cần) — that phrasing means the
    // gate is closed-by-not-needed, not still pending.
    const open = /\bopen\b/i.test(cells[2]) || (!appr && !/n\/a|not applicable|không cần/i.test(cells.join(' ')));
    out.push({ name: cells[0], int, appr, open });
  }
  return out;
}

/** Escapes regex metacharacters so a value from a parsed file is always safe to embed in a `new
 *  RegExp(...)` — defense in depth alongside the firstToken() cleanup in parseDossier below. */
const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function titleOf(md: string, id: string): string {
  const h = md.split('\n').find((l) => /^#\s/.test(l));
  if (!h) return id;
  let t = stripMarkdown(h.replace(/^#\s+/, ''));
  t = t.replace(/^Dossier(\s+Index)?\s*[—–-]\s*/i, '');
  t = t.replace(new RegExp(`^${escapeRegExp(id)}\\s*[·—–:-]\\s*`), '');
  return t || id;
}

export function parseDossier(md: string, ctx: DossierCtx, projectId: string): Slice {
  const kv = parseKeyValueList(md);
  // Real dossiers sometimes tack a disambiguating comment onto the `- **ID:**` line itself (seen
  // in ALPHA-Hub: "SLICE-001 (scope `notifications-app` — not `invoice-app`'s SLICE-001; …)"),
  // which parseKeyValueList captures verbatim as the value. An ID is always a single WORK_ITEM_ID
  // token (spec §11.4) — firstToken() keeps just that and drops the trailing prose, both so this
  // stays the intended id and so it's safe to embed in the RegExp titleOf() builds below.
  const localId = firstToken(kv['ID'] ?? '') || ctx.folderId;
  const scopeStage = kv['Scope / Stage'] ?? '';
  const statusRaw = (kv['Status'] ?? '').trim();
  const status = statusRaw.toLowerCase().split(/[\s,]+/)[0] ?? '';
  const lifecycle: Lifecycle = (LIFECYCLES as readonly string[]).includes(status) ? (status as Lifecycle) : 'unknown';
  const gates = parseGatesTable(md);
  const product = (kv['Product'] ?? '').trim();
  const components = [...(kv['Component bị ảnh hưởng'] ?? '').matchAll(/components\/([\w.-]+)/g)].map((m) => m[1]);
  const branch = ctx.codeMd?.match(/`((?:feat|fix|release|hotfix|chore|refactor)\/[^`\s]+)`/)?.[1] ?? null;
  return {
    id: `${projectId}:${localId}`, localId, projectId,
    title: titleOf(md, localId),
    lifecycle, lifecycleRaw: statusRaw || scopeStage,
    currentStage: inferStage(scopeStage, gates, ctx.files),
    nextHumanGate: gates.filter((g) => g.open).at(-1)?.name ?? null,
    components, branch, source: ctx.path, hasPendingGate: false,
    // The folder a dossier lives in is the zone; Product: only places flat delivery/<kind>/ dossiers
    // (ALPHA-Hub CR-007 sits in core-platform/ but says "Product: ALPHA Foundation").
    kind: ctx.kind, productKey: ctx.productFolder ?? (product || null), zoneKey: null, gates,
  };
}

async function dirs(p: string): Promise<string[]> {
  try { return (await readdir(p, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; }
}

/** Sub-folders allowed between delivery/<product>/ and a kind folder (ALPHA-Hub:
 *  invoice-app/mo-alpha/phase-1/slices/ is 2). */
const MAX_PRODUCT_NESTING = 3;

/** delivery/<kind>/<ID>/ (spec §10.2) and the legacy delivery/<product>/[<sub>/…]<kind>/<ID>/ —
 *  zone = the top-level <product>, whatever the nesting below it. Never archive/, at any depth. */
export async function listDossiers(root: string): Promise<{ indexPath: string; ctx: DossierCtx }[]> {
  const delivery = join(root, 'project-hub', 'delivery');
  const kindDirs: { dir: string; kind: WorkItemKind; product: string | null }[] = [];
  const walk = async (dir: string, product: string, depth: number): Promise<void> => {
    for (const name of await dirs(dir)) {
      if (name === 'archive' || WORK_ITEM_ID.test(name)) continue;
      if (KIND_FOLDERS[name]) kindDirs.push({ dir: join(dir, name), kind: KIND_FOLDERS[name], product });
      else if (depth < MAX_PRODUCT_NESTING) await walk(join(dir, name), product, depth + 1);
    }
  };
  for (const name of await dirs(delivery)) {
    if (name === 'archive') continue;
    if (KIND_FOLDERS[name]) kindDirs.push({ dir: join(delivery, name), kind: KIND_FOLDERS[name], product: null });
    else await walk(join(delivery, name), name, 0);
  }
  const out: { indexPath: string; ctx: DossierCtx }[] = [];
  for (const kd of kindDirs) {
    for (const id of await dirs(kd.dir)) {
      if (!WORK_ITEM_ID.test(id)) continue;
      const folder = join(kd.dir, id);
      let names: string[] = [];
      try { names = await readdir(folder); } catch { continue; }
      // index.md always wins; legacy dossiers (real ALPHA delivery/k-budget-cost-management/
      // slices/SLICE-003…009) ship only plan.md — use that so they still get listed.
      const dossierFile = names.includes('index.md') ? 'index.md' : names.includes('plan.md') ? 'plan.md' : null;
      if (!dossierFile) continue;
      let codeMd: string | null = null;
      if (names.includes('code.md')) { try { codeMd = await readFile(join(folder, 'code.md'), 'utf8'); } catch { /* optional */ } }
      out.push({ indexPath: join(folder, dossierFile), ctx: { path: join(folder, dossierFile), folderId: id, kind: kd.kind, productFolder: kd.product, files: new Set(names), codeMd } });
    }
  }
  return out;
}

export function projectSlice(projectId: string, root: string): Slice {
  return {
    id: `${projectId}:${PROJECT_SLICE}`, localId: PROJECT_SLICE, projectId, title: 'Project',
    lifecycle: 'unknown', lifecycleRaw: '', currentStage: null, nextHumanGate: null, components: [], branch: null,
    source: join(root, 'project-hub'), hasPendingGate: false, kind: 'project', productKey: null, zoneKey: null, gates: [],
  };
}
