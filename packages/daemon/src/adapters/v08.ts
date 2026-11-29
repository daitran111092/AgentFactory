import { readFile, stat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { AidlcAdapter, AdapterParseResult } from './types.ts';
import type { Slice, Unit, GateSignal, StageCode, StageStatus, Lifecycle } from '@af/shared';
import { parseKeyValueList, parseCurrentPositionTable, currentPositionSection, firstToken, stripMarkdown } from './parseUtils.ts';

const LIFECYCLE_VALUES: readonly Lifecycle[] = ['discovery', 'ready', 'in-progress', 'verify', 'done', 'blocked', 'cancelled'] as const;

const STAGE_CODES = new Set<StageCode>([
  'S1','S2','S3','S4','S5','S6','S7','S8','S9',
  'S10','S10b','S11','S12','S13','S14','S14a','S14b','S14c','S15','S16','S17',
]);

function coerceLifecycle(raw: string): Lifecycle {
  const norm = firstToken(raw).toLowerCase();
  return (LIFECYCLE_VALUES as readonly string[]).includes(norm) ? (norm as Lifecycle) : 'unknown';
}

/**
 * Finds the first stage reference in free text, lenient about how v0.8 files write it:
 * `S14a`, `Stage 15`, or a bare lettered code like `14c`. A bare number alone is too
 * ambiguous ("ALL 5 UNITS"), so it only counts after "Stage" or with an S prefix.
 * Returns the earliest match that is a real StageCode, else null.
 */
export function stageFrom(raw: string): StageCode | null {
  const text = stripMarkdown(raw);
  const re = /\bS(\d{1,2}[abc]?)\b|\bStage\s+(\d{1,2}[abc]?)\b|\b(\d{1,2}[abc])\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const code = `S${(m[1] ?? m[2] ?? m[3]).toLowerCase()}` as StageCode;
    if (STAGE_CODES.has(code)) return code;
  }
  return null;
}

/**
 * Gate options named in the prompt text itself, e.g. "User gate: Request Changes / Continue
 * to Stage 15 (Build) — the per-unit loop is complete" → ['Request Changes', 'Continue to
 * Stage 15 (Build)']. Falls back to ['approve', 'reject'] when the text names no choices.
 */
export function gateOptionsFrom(text: string): string[] {
  let t = text;
  const colon = t.indexOf(':');
  if (colon > 0 && colon <= 30) t = t.slice(colon + 1);
  t = t.split(/\s+[—–]\s+|\s+--\s+/)[0] ?? '';
  const parts = t.split(/\s+\/\s+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2 && parts.every((p) => p.length <= 60)) return parts;
  return ['approve', 'reject'];
}

function coerceStatus(raw: string): StageStatus {
  const t = firstToken(raw).toLowerCase();
  if (t.startsWith('awaiting')) return 'awaiting-gate';
  if (t === 'active') return 'active';
  if (t === 'done' || t === 'skipped' || t === 'not-started') return t;
  return 'unknown';
}

export const v08Adapter: AidlcAdapter = {
  version: 'v0.8',

  async detect(root: string): Promise<boolean> {
    try {
      const s = await stat(join(root, 'aidlc-docs', 'aidlc-state.md'));
      return s.isFile();
    } catch { return false; }
  },

  async parseProject(root: string, projectId: string): Promise<AdapterParseResult> {
    const statePath = join(root, 'aidlc-docs', 'aidlc-state.md');
    let md = '';
    try { md = await readFile(statePath, 'utf8'); }
    catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      // Gone (deleted, branch switch) → no slices: a legitimate state, not an error.
      if (code === 'ENOENT' || code === 'ENOTDIR') return { slices: [], units: [], gates: [] };
      // Present but unreadable → SP1 §10: the slice shows as unknown with its source path.
      console.warn(`[adapter v0.8] cannot read ${statePath}:`, err);
    }

    const kv = parseKeyValueList(md);
    const section = currentPositionSection(md);
    // Section-scoped first ("## Current Stage" beats a "- Phase:" under "## Project"), then any
    // key/value line anywhere in the file (PM Tool's top-level "**Phase:** …" header).
    const sectionPos = parseCurrentPositionTable(md);
    // Status/Awaiting have no file-wide fallback (unlike Phase/Stage): a "- Status: …" or
    // "- Awaiting: …" bullet anywhere else in the file (an unrelated table's column header, a
    // stray note) must never be read as the CURRENT gate signal — only the Current position
    // section itself (sectionPos, already section-scoped) may set them.
    const pos = {
      phase: sectionPos.phase ?? kv['Phase'],
      stage: sectionPos.stage ?? kv['Current Stage'] ?? kv['Stage'],
      status: sectionPos.status,
      awaiting: sectionPos.awaiting,
    };
    const localId = kv['ID'] || 'SLICE-main';
    const sliceId = `${projectId}:${localId}`;

    const lifecycleRaw = kv['Lifecycle state'] || '';
    const lifecycle = coerceLifecycle(lifecycleRaw);
    // 'Scope / Stage' ('construction / S14a') wins; then the position's stage; then, for a
    // prose-only section, its first paragraph (PM Tool: "… — Stage 7 (Product Design) complete").
    const currentStage = stageFrom(kv['Scope / Stage'] || '')
      ?? stageFrom(pos.stage || '')
      ?? (pos.stage === undefined && section ? stageFrom(section.trim().split(/\n\s*\n/)[0] ?? '') : null);
    const nextHumanGate = (kv['Next human gate'] || '').trim() || null;
    const components = (kv['Affected components'] || '')
      .split(',').map((c) => stripMarkdown(c).trim()).filter(Boolean);

    const slice: Slice = {
      id: sliceId, localId, projectId,
      title: localId,
      lifecycle, lifecycleRaw: stripMarkdown(lifecycleRaw),
      currentStage, nextHumanGate,
      components,
      branch: firstToken(kv['Branch'] || '') || null,
      source: statePath,
      hasPendingGate: false, // set by World Model layer after gate reconciliation
    };

    // Gate signals
    const gates: GateSignal[] = [];
    const status = coerceStatus(pos.status || '');
    if (status === 'awaiting-gate' || nextHumanGate) {
      const text = (nextHumanGate || pos.awaiting || 'human approval required').trim();
      if (text) {
        gates.push({
          sliceId, text,
          options: gateOptionsFrom(text),
          source: `${statePath}#current-position`,
        });
      }
    }

    // Units: aidlc-docs/construction/UNIT-*
    const units: Unit[] = [];
    try {
      const cons = join(root, 'aidlc-docs', 'construction');
      const entries = await readdir(cons, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory() || !e.name.startsWith('UNIT-')) continue;
        units.push({
          id: `${sliceId}:${e.name}`, sliceId, title: e.name,
          stage: null, status: 'unknown',
          source: join(cons, e.name),
        });
      }
    } catch { /* no construction dir → no units */ }

    return { slices: [slice], units, gates };
  },

  watchPaths(root: string): string[] {
    return [join(root, 'aidlc-docs')];
  },
};
