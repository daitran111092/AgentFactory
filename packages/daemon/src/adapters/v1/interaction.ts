import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseKeyValueList, stripMarkdown } from '../parseUtils.ts';

export interface GateRequest { id: string; text: string; options: string[]; refs: string[]; path: string }

const REF = /\b(?:SLICE|CR|BASE|HOTFIX|CUTOVER|DATA-MIG)-\d+\b/g;
const MAX_TEXT = 1000;

function sectionBody(md: string, name: string): string {
  const lines = md.split('\n');
  const i = lines.findIndex((l) => new RegExp(`^##\\s+${name}\\b`, 'i').test(l));
  if (i < 0) return '';
  const j = lines.findIndex((l, k) => k > i && /^##\s/.test(l));
  return lines.slice(i + 1, j < 0 ? undefined : j).join('\n').trim();
}

/** A §15 interaction record that is an open gate request, or null (spec map-v1 §3.4). */
export function parseGateRequest(md: string, path: string): GateRequest | null {
  const kv = parseKeyValueList(md);
  const id = (kv['ID'] ?? '').trim();
  if (!/^INT-\d+$/.test(id)) return null;
  if ((kv['Kind'] ?? '').trim().toLowerCase() !== 'gate-request') return null;
  if (!/^open\b/i.test((kv['Status'] ?? '').trim())) return null;
  const heading = md.split('\n').find((l) => /^#\s/.test(l));
  const title = heading ? stripMarkdown(heading.replace(/^#\s+/, '')).replace(/^Interaction\s*[—–-]\s*/i, '') : '';
  const question = stripMarkdown(sectionBody(md, 'Question'));
  const options = [...sectionBody(md, 'Options shown').matchAll(/^\s*\d+\.\s+\*\*(.+?)\*\*/gm)].map((m) => stripMarkdown(m[1]).replace(/[.:]$/, ''));
  const text = [`${id}${title ? ` — ${title}` : ''}`, question].filter(Boolean).join('\n').slice(0, MAX_TEXT);
  const refs = [...`${kv['Scope'] ?? ''} ${kv['Context refs'] ?? ''}`.matchAll(REF)].map((m) => m[0]);
  return { id, text, options: options.length ? options : ['approve', 'reject'], refs, path };
}

/** INT-*.md under .aidlc/audit/interactions/<yyyy-mm>[-n]/ — legacy/ is never read. */
export async function listInteractionFiles(root: string): Promise<string[]> {
  const base = join(root, 'project-hub', '.aidlc', 'audit', 'interactions');
  let months: string[] = [];
  try { months = (await readdir(base, { withFileTypes: true })).filter((e) => e.isDirectory() && e.name !== 'legacy').map((e) => e.name); } catch { return []; }
  const out: string[] = [];
  for (const m of months.sort()) {
    try { for (const f of (await readdir(join(base, m))).sort()) if (/^INT-\d+.*\.md$/.test(f)) out.push(join(base, m, f)); } catch { /* skip */ }
  }
  return out;
}
