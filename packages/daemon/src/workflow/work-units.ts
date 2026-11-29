import { MARKER, type BacklogItem, type BacklogSection } from './line-sources.ts';

export { MARKER };

const CODE = /([a-z]+)-(\d+)((?:\/\d+)*)/gi;
const THRESHOLD = 0.5;
/** Most advanced first: the order items are matched and the section a unit is shown in. */
const ORDER: BacklogSection[] = ['done', 'now', 'ready', 'inbox'];
const SHA = /^(?=[0-9a-f]*\d)[0-9a-f]{7,40}$/;
const STOP = new Set(['commit', 'done', 'trong', 'code', 'cho', 'chưa', 'thật', 'cần', 'the', 'and', 'with', 'for']);
const NUMBER = /^\d{3,6}$/;

/**
 * Match tokens (spec work-units §2.2): words >= 3 chars (lowercased, Vietnamese kept), backtick spans whole, item codes
 * (`TASK-138/139` gives `task-138`, `138`, `139`). `(…)` asides and progress noise (stopwords, shas) carry no identity;
 * only backticks, codes and 3–6 digit numbers survive inside an aside.
 */
export function tokensOf(text: string): Set<string> {
  const out = new Set<string>();
  const keep = (rest: string, words: boolean): string => {
    rest = rest.replace(/`([^`]+)`/g, (_, x: string) => { out.add(x.trim()); return ' '; });
    rest = rest.replace(CODE, (_, p: string, n: string, tail: string) => {
      out.add(`${p}-${n}`); out.add(n);
      for (const m of tail.split('/')) if (m) out.add(m);
      return ' ';
    });
    for (const w of rest.split(/[^\p{L}\p{N}]+/u)) {
      if (words ? w.length >= 3 && !STOP.has(w) && !SHA.test(w) : NUMBER.test(w)) out.add(w);
    }
    return '';
  };
  const lower = text.toLowerCase().replace(/\*\*/g, '');
  const asides: string[] = [];
  const main = lower.replace(/`[^`]*`|\(([^()]*)\)/g, (m, a?: string) => {
    if (a === undefined) return m;
    asides.push(a);
    return ' ';
  });
  keep(main, true);
  for (const a of asides) keep(a, false);
  return out;
}

const headOf = (t: string): string => {
  const s = t.replace(/\*\*/g, '');
  const i = s.indexOf(' — ');
  return i < 0 ? s : s.slice(0, i);
};
const overlap = (a: string, b: string): number => {
  const A = tokensOf(a), B = tokensOf(b);
  let shared = 0;
  for (const t of A) if (B.has(t)) shared++;
  return shared < 2 ? 0 : shared / Math.min(A.size, B.size);
};
const LEAD_CODE = /^\s*[a-z]+-\d+/i;

/** Best of whole text and head (before ` — `): |A∩B| / min(|A|,|B|), 0 unless >= 2 shared; 0 when both heads lead with codes that share no number. */
export function similarity(a: string, b: string): number {
  const ha = headOf(a), hb = headOf(b);
  if (LEAD_CODE.test(ha) && LEAD_CODE.test(hb)) {
    const nb = tokensOf(hb);
    if (![...tokensOf(ha)].some((t) => NUMBER.test(t) && nb.has(t))) return 0;
  }
  return Math.max(overlap(a, b), overlap(ha, hb));
}

export interface KnownUnit { id: string; text: string; section: BacklogSection }
export interface MatchedItem { id: string; item: BacklogItem; copies: { section: BacklogSection; text: string }[] }

/**
 * Give every item a work-unit id: its marker, else the most similar known unit / earlier item (>= 0.5), else a new id.
 * Items are processed Done → Now → Ready → Inbox so a unit shows at its most advanced copy; marked items are
 * registered first so unmarked copies can join them.
 */
export function matchBacklogItems(
  items: BacklogItem[], known: KnownUnit[], newId: () => string,
): { matched: MatchedItem[]; assign: Map<number, string> } {
  const assign = new Map<number, string>();
  // `section` is set for unmarked items of this parse: two of them in one section are different work, never copies.
  const candidates: { id: string; text: string; section?: BacklogSection }[] = known.map((k) => ({ id: k.id, text: k.text }));
  for (const it of items) if (it.marker) { assign.set(it.index, it.marker); candidates.push({ id: it.marker, text: it.text }); }
  const ordered = [...items].sort((a, b) => ORDER.indexOf(a.section) - ORDER.indexOf(b.section) || a.index - b.index);
  for (const it of ordered) {
    if (assign.has(it.index)) continue;
    let best: { id: string; score: number } | null = null;
    for (const c of candidates) {
      if (c.section === it.section) continue;
      const score = similarity(it.text, c.text);
      if (score >= THRESHOLD && (!best || score > best.score)) best = { id: c.id, score };
    }
    const id = best?.id ?? newId();
    assign.set(it.index, id);
    candidates.push({ id, text: it.text, section: it.section });
  }
  const byId = new Map<string, MatchedItem>();
  for (const it of ordered) {
    const id = assign.get(it.index)!;
    const m = byId.get(id);
    if (m) m.copies.push({ section: it.section, text: it.text });
    else byId.set(id, { id, item: it, copies: [] });
  }
  return { matched: [...byId.values()], assign };
}

/** Append ` <!-- af:id -->` to the first line of each item lacking a marker; null when there is nothing to insert. */
export function insertMarkers(md: string, assign: Map<number, string>, items: BacklogItem[]): string | null {
  const rows = md.split('\n');
  let changed = false;
  for (const it of items) {
    const id = assign.get(it.index);
    if (it.marker || !id) continue;
    const cr = rows[it.line]!.endsWith('\r');
    const base = cr ? rows[it.line]!.slice(0, -1) : rows[it.line]!;
    rows[it.line] = `${base} <!-- af:${id} -->${cr ? '\r' : ''}`;
    changed = true;
  }
  return changed ? rows.join('\n') : null;
}
