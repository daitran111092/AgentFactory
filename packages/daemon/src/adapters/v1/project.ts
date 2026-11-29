import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { OperatingModel } from '@af/shared';
import { parseKeyValueList } from '../parseUtils.ts';
import type { ProjectMeta } from '../types.ts';

export function parseProjectMeta(md: string): ProjectMeta {
  const kv = parseKeyValueList(md);
  const id = (kv['ID'] ?? '').trim();
  const model = (kv['Model'] ?? '').toLowerCase();
  const operatingModel: OperatingModel | null = model.startsWith('continuous') ? 'continuous' : model.includes('phase') ? 'phase-gated' : null;
  return { hubIdHint: id || null, operatingModel };
}

/** project-hub/project.md, else the older document shape's project-hub/.aidlc/project.md (AI-DLC DOC_SHAPE_LEGACY). */
export async function readProjectMeta(root: string): Promise<ProjectMeta> {
  for (const rel of [['project-hub', 'project.md'], ['project-hub', '.aidlc', 'project.md']]) {
    try { return parseProjectMeta(await readFile(join(root, ...rel), 'utf8')); } catch { /* try next */ }
  }
  return { hubIdHint: null, operatingModel: null };
}
