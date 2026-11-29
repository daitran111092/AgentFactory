export function stripMarkdown(s: string): string {
  return s
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function firstToken(s: string): string {
  const t = s.trim().split(/[\s/,]+/)[0] ?? '';
  return t;
}

// Key/value line shapes seen in real v0.8 state files (SP1 §7.4, lenient):
//   - **Key:** value     (bulleted, bold key — the crafted/dogfood layout)
//   **Key:** value       (top-level bold key — web-portal / PM Tool headers)
//   - Key: value         (bulleted, plain key — WEB-AIDLC)
// The key is kept short and word-like so prose bullets ("- [x] Stage 4 — …: …") don't match.
const KV_BOLD = /^[ \t]*(?:-[ \t]+)?\*\*([^:*\n]{1,60}):\*\*[ \t]*(.*)$/;
const KV_BOLD_OUTSIDE = /^[ \t]*(?:-[ \t]+)?\*\*([^:*\n]{1,60})\*\*:[ \t]*(.*)$/;
const KV_PLAIN = /^[ \t]*-[ \t]+([A-Za-z][A-Za-z0-9 /_-]{0,39}):[ \t]+(.*)$/;

function matchKv(line: string): [string, string] | null {
  const m = KV_BOLD.exec(line) ?? KV_BOLD_OUTSIDE.exec(line) ?? KV_PLAIN.exec(line);
  if (!m) return null;
  const key = m[1].trim();
  return key ? [key, stripMarkdown(m[2])] : null;
}

export function parseKeyValueList(md: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of md.split('\n')) {
    const kv = matchKv(line);
    if (kv && !(kv[0] in out)) out[kv[0]] = kv[1];
  }
  return out;
}

export interface CurrentPosition { phase?: string; stage?: string; status?: string; awaiting?: string }

/** Canonical field ← accepted key spellings (lowercased, markdown stripped). */
const POSITION_KEYS: Record<keyof CurrentPosition, string[]> = {
  phase: ['phase'],
  stage: ['current stage', 'stage'],
  status: ['status'],
  awaiting: ['awaiting'],
};

function canonicalKey(raw: string): keyof CurrentPosition | undefined {
  // Drop emoji / punctuation noise ("✅ Verified") before comparing.
  const k = stripMarkdown(raw).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  for (const [field, names] of Object.entries(POSITION_KEYS) as [keyof CurrentPosition, string[]][]) {
    if (names.includes(k)) return field;
  }
  return undefined;
}

const SECTION_HEADING = /^#{2,3}[ \t]+(current position|current stage)\b.*$/im;

/** Returns the body of the "Current position" / "Current stage" section (until the next heading). */
export function currentPositionSection(md: string): string | null {
  const m = SECTION_HEADING.exec(md);
  if (!m) return null;
  const rest = md.slice(m.index + m[0].length);
  const next = /^#{1,3}[ \t]/m.exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

/**
 * Reads the "Current position" section in any of the layouts seen in real v0.8 projects:
 * a horizontal table (header row + separator + value row), a vertical 2-column key/value
 * table (`| **Status** | \`awaiting-approval\` |`), or key/value lines (`- Status: …`).
 */
export function parseCurrentPositionTable(md: string): CurrentPosition {
  const block = currentPositionSection(md);
  if (block === null) return {};
  const out: CurrentPosition = {};
  const set = (field: keyof CurrentPosition | undefined, raw: string | undefined) => {
    if (!field || out[field] !== undefined || raw === undefined) return;
    const v = stripMarkdown(raw);
    if (v.length) out[field] = v;
  };

  const rows = block.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('|')).map(splitRow);
  if (rows.length >= 3) {
    const header = rows[0];
    const headerFields = header.map(canonicalKey);
    if (headerFields.some(Boolean)) {
      // Horizontal: header names the columns, row 3 carries the values.
      const values = rows[2];
      if (values.length >= header.length) headerFields.forEach((f, i) => set(f, values[i]));
    } else {
      // Vertical: each row is `| key | value |`.
      for (const r of rows.slice(1)) if (r.length >= 2) set(canonicalKey(r[0]), r[1]);
    }
  }

  for (const line of block.split('\n')) {
    const kv = matchKv(line);
    if (kv) set(canonicalKey(kv[0]), kv[1]);
  }
  return out;
}

function splitRow(row: string): string[] {
  return row.split('|').slice(1, -1).map((c) => c.trim());
}
