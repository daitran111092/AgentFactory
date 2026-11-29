import { describe, it, expect, vi } from 'vitest';
import { cpSync, chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { v1Adapter } from '../../src/adapters/v1.ts';
import { parseProjectMeta } from '../../src/adapters/v1/project.ts';
import { inferStage, parseDossier, parseGatesTable, listDossiers, type DossierCtx } from '../../src/adapters/v1/dossier.ts';
import { parseGateRequest } from '../../src/adapters/v1/interaction.ts';
import { tmpDir } from '../helpers.ts';

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, '..', 'fixtures', 'hub-v1');
const LEGACY = resolve(here, '..', 'fixtures', 'hub-v1-legacy');
const DUP = resolve(here, '..', 'fixtures', 'hub-v1-dup');
const byLocal = (r: Awaited<ReturnType<typeof v1Adapter.parseProject>>, id: string) => r.slices.find((s) => s.localId === id)!;

describe('v1 project meta', () => {
  it('reads ID and operating model', () => {
    expect(parseProjectMeta('- **ID:** ALPHA\n\n## Operating model\n\n- **Model:** continuous\n')).toEqual({ hubIdHint: 'ALPHA', operatingModel: 'continuous' });
    expect(parseProjectMeta('- **ID:** X\n- **Model:** Phase-Gated\n').operatingModel).toBe('phase-gated');
    expect(parseProjectMeta('nothing')).toEqual({ hubIdHint: null, operatingModel: null });
  });
});

describe('v1 adapter — spec-shape hub', () => {
  it('returns meta, the synthetic project slice first, then one slice per live dossier', async () => {
    const r = await v1Adapter.parseProject(HUB, 'P');
    expect(r.meta).toEqual({ hubIdHint: 'ALPHA', operatingModel: 'continuous' });
    expect(r.slices.map((s) => s.localId)).toEqual(['~project', 'CR-002', 'SLICE-010', 'SLICE-012', 'SLICE-013']);
    expect(r.slices[0]).toMatchObject({ id: 'P:~project', kind: 'project', title: 'Project', productKey: null, lifecycle: 'unknown', currentStage: null });
    expect(r.units).toEqual([]);
  });

  it('parses a dossier header, product, components, branch and gates table', async () => {
    const s = byLocal(await v1Adapter.parseProject(HUB, 'P'), 'SLICE-010');
    expect(s).toMatchObject({
      id: 'P:SLICE-010', title: 'Master data', kind: 'slice', productKey: 'sales-core', lifecycle: 'in-progress',
      currentStage: 'S10', components: ['k-treasury-core', 'k-treasury-mo'], branch: 'feat/slice-010-master-data', hasPendingGate: false,
    });
    expect(s.gates).toEqual([
      { name: 'Delivery Scope/Ready → PO/PM', int: 'INT-0100', appr: 'APPR-0110', open: false },
      { name: 'Technical Design → Tech Lead', int: 'INT-0107', appr: null, open: true },
    ]);
    expect(s.source.endsWith(join('SLICE-010', 'index.md'))).toBe(true);
  });

  it('infers the stage from the open gate, then from dossier files', async () => {
    const r = await v1Adapter.parseProject(HUB, 'P');
    expect(byLocal(r, 'CR-002')).toMatchObject({ kind: 'cr', currentStage: 'S9', productKey: 'core-platform' });
    expect(byLocal(r, 'SLICE-013').currentStage).toBe('S14c');
    expect(byLocal(r, 'SLICE-012')).toMatchObject({ currentStage: null, productKey: null, lifecycle: 'ready' });
  });

  it('ignores archive/ and stray files', async () => {
    const r = await v1Adapter.parseProject(HUB, 'P');
    expect(r.slices.some((s) => s.localId === 'SLICE-008')).toBe(false);
  });

  it('watches delivery, interactions and both project.md locations', () => {
    expect(v1Adapter.watchPaths('/r')).toEqual([
      '/r/project-hub/delivery', '/r/project-hub/.aidlc/audit/interactions', '/r/project-hub/project.md', '/r/project-hub/.aidlc/project.md',
    ]);
  });
});

describe('v1 adapter — legacy-shape hub (ALPHA today)', () => {
  it('parses a legacy-shape hub', async () => {
    const r = await v1Adapter.parseProject(LEGACY, 'P');
    expect(r.meta?.hubIdHint).toBe('ALPHA');
    expect(byLocal(r, 'SLICE-002')).toMatchObject({ productKey: 'sales-core', kind: 'slice', lifecycle: 'unknown', lifecycleRaw: 'delivery · construction', currentStage: null });
    expect(byLocal(r, 'CR-003')).toMatchObject({ productKey: 'k-budget-cost-management', kind: 'cr', lifecycleRaw: 'component k-budget-cost-management · intake' });
    expect(byLocal(r, 'SLICE-011')).toMatchObject({ title: 'SLICE-011', currentStage: 'S9', lifecycle: 'in-progress' });
  });

  it('skips an unreadable dossier but keeps the others', async () => {
    const root = tmpDir('af-hub-');
    cpSync(LEGACY, root, { recursive: true });
    const bad = join(root, 'project-hub', 'delivery', 'sales-core', 'slices', 'SLICE-099');
    mkdirSync(bad, { recursive: true });
    writeFileSync(join(bad, 'index.md'), '- **ID:** SLICE-099');
    chmodSync(join(bad, 'index.md'), 0o000);
    const r = await v1Adapter.parseProject(root, 'P');
    expect(r.slices.map((s) => s.localId)).toEqual(expect.arrayContaining(['SLICE-002', 'CR-003', 'SLICE-011']));
    expect(r.slices.some((s) => s.localId === 'SLICE-099')).toBe(false);
  });

  it('a hub with no delivery/ yields only the project slice', async () => {
    const root = tmpDir('af-hub-');
    mkdirSync(join(root, 'project-hub'), { recursive: true });
    writeFileSync(join(root, 'project-hub', 'project.md'), '- **ID:** EMPTY');
    const r = await v1Adapter.parseProject(root, 'P');
    expect(r.slices.map((s) => s.localId)).toEqual(['~project']);
  });
});

describe('v1 adapter — ID field with trailing prose (ALPHA-Hub smoke check)', () => {
  const ctx: DossierCtx = { path: '/x/SLICE-001/index.md', folderId: 'SLICE-001', kind: 'slice', productFolder: 'notifications-app', files: new Set(['index.md']), codeMd: null };

  it('does not throw when the ID line carries a disambiguating comment, and keeps just the ID token', () => {
    // Real shape seen in ALPHA-Hub: the `- **ID:**` line's value runs on past the ID itself with
    // a parenthetical note. parseKeyValueList captures the whole remainder of the line as the
    // value, which used to (a) become the slice's localId verbatim and (b) blow up titleOf()'s
    // `new RegExp(...)` on the stray `(` — this must neither throw nor keep the trailing prose.
    const md = [
      '# Dossier — SLICE-001 · notifications-app · Thông báo thay đổi sản phẩm (email)', '',
      "- **ID:** SLICE-001 (scope `notifications-app` — **not** `invoice-app`'s SLICE-001; the two",
      '  are separate scopes with separate delivery folders, see § Why this is a Slice below)',
      '- **Type:** dossier-index',
      '- **Scope / Stage:** delivery · construction not started',
      '- **Status:** in-progress',
    ].join('\n');
    let s: ReturnType<typeof parseDossier>;
    expect(() => { s = parseDossier(md, ctx, 'K'); }).not.toThrow();
    expect(s!).toMatchObject({ id: 'K:SLICE-001', localId: 'SLICE-001', title: 'notifications-app · Thông báo thay đổi sản phẩm (email)' });
  });
});

describe('v1 adapter — duplicate work-item ids across products (ALPHA-Hub: two SLICE-001s)', () => {
  it('re-keys localId/id under the product when two dossiers share the same id, keeping title as parsed', async () => {
    const r = await v1Adapter.parseProject(DUP, 'P');
    expect(r.slices.map((s) => s.localId).sort()).toEqual(['invoice-app/SLICE-001', 'notifications-app/SLICE-001', '~project']);
    const margin = byLocal(r, 'invoice-app/SLICE-001');
    const noti = byLocal(r, 'notifications-app/SLICE-001');
    expect(margin).toMatchObject({ id: 'P:invoice-app/SLICE-001', productKey: 'invoice-app', title: 'Margin change notification' });
    expect(noti).toMatchObject({ id: 'P:notifications-app/SLICE-001', productKey: 'notifications-app', title: 'Product change notification (email)' });
  });

  it('a unique id elsewhere in the same project is left alone', async () => {
    const root = tmpDir('af-hub-');
    cpSync(DUP, root, { recursive: true });
    mkdirSync(join(root, 'project-hub', 'delivery', 'sales-core', 'slices', 'SLICE-999'), { recursive: true });
    writeFileSync(join(root, 'project-hub', 'delivery', 'sales-core', 'slices', 'SLICE-999', 'index.md'), '# Dossier — SLICE-999 · Unique one\n\n- **ID:** SLICE-999\n');
    const r = await v1Adapter.parseProject(root, 'P');
    expect(byLocal(r, 'SLICE-999')).toMatchObject({ id: 'P:SLICE-999', productKey: 'sales-core' });
  });

  it('a gate ref naming the shared (pre-rename) id attaches ambiguously to the first sorted dossier and warns once', async () => {
    const root = tmpDir('af-hub-');
    cpSync(DUP, root, { recursive: true });
    const intDir = join(root, 'project-hub', '.aidlc', 'audit', 'interactions', '2026-09');
    mkdirSync(intDir, { recursive: true });
    writeFileSync(join(intDir, 'INT-0200-ambiguous.md'), [
      '# Interaction — Ambiguous ref', '',
      '- **ID:** INT-0200', '- **Scope:** delivery · SLICE-001', '- **Status:** Open', '- **Kind:** gate-request', '',
      '## Question', '', 'Approve?', '',
      '## Options shown', '', '1. **Approve** — go ahead.',
    ].join('\n'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const r = await v1Adapter.parseProject(root, 'P');
      const g = r.gates.find((x) => x.source.includes('INT-0200'))!;
      // Sorted (localeCompare) by the ORIGINAL shared id 'SLICE-001': both dossiers tie, so the
      // stable sort keeps listDossiers' own (directory-traversal) order — invoice-app sorts
      // before notifications-app alphabetically by directory name, and that's what
      // `readdir` returns first here.
      expect(g.sliceId).toBe('P:invoice-app/SLICE-001');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('ambiguous ref SLICE-001'));
    } finally { warn.mockRestore(); }
  });
});

describe('v1 adapter — final-fix wave', () => {
  it('item 3: a same-product collision that survives the productKey/kind rename falls back to the dossier path, warns once, and keeps ids distinct', async () => {
    const root = tmpDir('af-hub-');
    const base = join(root, 'project-hub', 'delivery', 'sales-core', 'slices');
    mkdirSync(join(base, 'SLICE-001'), { recursive: true });
    writeFileSync(join(base, 'SLICE-001', 'index.md'), '# Dossier — SLICE-001 · First\n\n- **ID:** SLICE-001\n');
    // A second dossier, same product, whose *own* ID field is overridden to collide with the
    // first one even after the `<productKey>/<ID>` rename (both would become sales-core/SLICE-001).
    mkdirSync(join(base, 'SLICE-002'), { recursive: true });
    writeFileSync(join(base, 'SLICE-002', 'index.md'), '# Dossier — SLICE-002 · Second\n\n- **ID:** SLICE-001\n');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const r = await v1Adapter.parseProject(root, 'P');
      const ids = r.slices.map((s) => s.localId).sort();
      expect(ids).toEqual(['sales-core/slices/SLICE-001', 'sales-core/slices/SLICE-002', '~project']);
      expect(r.slices.map((s) => s.id)).toEqual(expect.arrayContaining(['P:sales-core/slices/SLICE-001', 'P:sales-core/slices/SLICE-002']));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('still collides'));
    } finally { warn.mockRestore(); }
  });

  it('item 4: a legacy dossier with only plan.md (no index.md) is listed, using plan.md as the dossier file', async () => {
    const root = tmpDir('af-hub-');
    const folder = join(root, 'project-hub', 'delivery', 'k-budget-cost-management', 'slices', 'SLICE-003');
    mkdirSync(folder, { recursive: true });
    // No usable `# ` heading and no Status: line, so title/lifecycle both fall back.
    writeFileSync(join(folder, 'plan.md'), '- **ID:** SLICE-003\n- **Scope / Stage:** delivery\n');
    const r = await v1Adapter.parseProject(root, 'P');
    const s = byLocal(r, 'SLICE-003');
    expect(s).toMatchObject({ id: 'P:SLICE-003', title: 'SLICE-003', lifecycle: 'unknown', productKey: 'k-budget-cost-management' });
    expect(s.source.endsWith(join('SLICE-003', 'plan.md'))).toBe(true);
  });

  it('item 4: plan.md carries a Status: and a usable heading', async () => {
    const root = tmpDir('af-hub-');
    const folder = join(root, 'project-hub', 'delivery', 'slices', 'SLICE-004');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'plan.md'), '# Dossier — SLICE-004 · Legacy plan\n\n- **ID:** SLICE-004\n- **Status:** in-progress\n');
    const s = byLocal(await v1Adapter.parseProject(root, 'P'), 'SLICE-004');
    expect(s).toMatchObject({ title: 'Legacy plan', lifecycle: 'in-progress' });
  });

  it('item 4: index.md wins over plan.md when both exist', async () => {
    const root = tmpDir('af-hub-');
    const folder = join(root, 'project-hub', 'delivery', 'slices', 'SLICE-005');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'plan.md'), '# Dossier — SLICE-005 · From plan\n\n- **ID:** SLICE-005\n');
    writeFileSync(join(folder, 'index.md'), '# Dossier — SLICE-005 · From index\n\n- **ID:** SLICE-005\n');
    const list = await listDossiers(root);
    expect(list).toHaveLength(1);
    expect(list[0].indexPath.endsWith(join('SLICE-005', 'index.md'))).toBe(true);
  });

  it('item 6: gate row open/closed from the APPR cell and n/a phrasing', () => {
    const md = [
      '## Gates and approvals', '',
      '| Gate | INT | APPR | Date | Result |',
      '|---|---|---|---|---|',
      '| A | INT-1 | APPR-1 | — | Approved |',
      '| B | INT-2 | Open | — | — |',
      '| C | INT-3 | — | — | — |',
      '| D | INT-4 | Not Applicable | — | — |',
      '| E | INT-5 | không cần APPR | — | — |',
    ].join('\n');
    const gates = parseGatesTable(md);
    expect(gates.map((g) => g.open)).toEqual([false, true, true, false, false]);
  });

  it('item 7: Product: value goes through stripMarkdown', () => {
    const md = '# Dossier — SLICE-001 · Test\n\n- **ID:** SLICE-001\n- **Product:** `sales-core`\n';
    const ctx: DossierCtx = { path: '/x/SLICE-001/index.md', folderId: 'SLICE-001', kind: 'slice', productFolder: null, files: new Set(['index.md']), codeMd: null };
    expect(parseDossier(md, ctx, 'P').productKey).toBe('sales-core');
  });

  it('item 16: the product folder wins over a Product: line (ALPHA-Hub CR-007 "ALPHA Foundation" in core-platform/)', () => {
    const md = '# Dossier — CR-007 · Test\n\n- **ID:** CR-007\n- **Product:** ALPHA Foundation\n';
    const ctx: DossierCtx = { path: '/x/CR-007/index.md', folderId: 'CR-007', kind: 'cr', productFolder: 'core-platform', files: new Set(['index.md']), codeMd: null };
    expect(parseDossier(md, ctx, 'P').productKey).toBe('core-platform');
  });

  it('item 8: listDossiers skips a delivery/archive folder', async () => {
    const root = tmpDir('af-hub-');
    mkdirSync(join(root, 'project-hub', 'delivery', 'slices', 'SLICE-001'), { recursive: true });
    writeFileSync(join(root, 'project-hub', 'delivery', 'slices', 'SLICE-001', 'index.md'), '# Dossier — SLICE-001\n\n- **ID:** SLICE-001\n');
    // A kind folder nested under delivery/archive/ — same shape as a live one, so this proves
    // archive/ itself is skipped rather than merely lacking WORK_ITEM_ID folders.
    mkdirSync(join(root, 'project-hub', 'delivery', 'archive', 'slices', 'SLICE-999'), { recursive: true });
    writeFileSync(join(root, 'project-hub', 'delivery', 'archive', 'slices', 'SLICE-999', 'index.md'), '# Dossier — SLICE-999\n\n- **ID:** SLICE-999\n');
    const list = await listDossiers(root);
    expect(list.map((d) => d.ctx.folderId)).toEqual(['SLICE-001']);
  });

  it('item 15: kind folders nested deeper under a product (ALPHA-Hub invoice-app/<sub>/…) are listed under that product', async () => {
    const root = tmpDir('af-hub-');
    const product = join(root, 'project-hub', 'delivery', 'invoice-app');
    const noti = join(product, 'notification', 'slices', 'SLICE-001');
    const mo = join(product, 'mo-alpha', 'phase-1', 'slices', 'SLICE-001');
    mkdirSync(join(noti, 'drafts'), { recursive: true });
    mkdirSync(mo, { recursive: true });
    writeFileSync(join(noti, 'index.md'), '# Dossier — SLICE-001 · Notification\n\n- **ID:** SLICE-001\n');
    writeFileSync(join(mo, 'index.md'), '# Dossier — SLICE-001 · MO\n\n- **ID:** SLICE-001\n');
    // archive/ is skipped at any depth, not only directly under delivery/.
    mkdirSync(join(product, 'notification', 'archive', 'slices', 'SLICE-009'), { recursive: true });
    writeFileSync(join(product, 'notification', 'archive', 'slices', 'SLICE-009', 'index.md'), '# Dossier — SLICE-009\n\n- **ID:** SLICE-009\n');
    const list = await listDossiers(root);
    expect(list.map((d) => d.ctx.productFolder)).toEqual(['invoice-app', 'invoice-app']);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const r = await v1Adapter.parseProject(root, 'P');
      expect(r.slices.map((s) => s.localId).sort()).toEqual([
        'invoice-app/mo-alpha/phase-1/slices/SLICE-001', 'invoice-app/notification/slices/SLICE-001', '~project',
      ]);
      expect(r.slices.filter((s) => s.kind === 'slice').every((s) => s.productKey === 'invoice-app')).toBe(true);
    } finally { warn.mockRestore(); }
  });

  it('item 13: dossier ordering uses numeric localeCompare (non-padded ids sort numerically, not lexicographically)', async () => {
    const root = tmpDir('af-hub-');
    // Plain string sort would put SLICE-10 before SLICE-2 ('1' < '2'); numeric localeCompare
    // must order these by their numeric value instead.
    for (const id of ['SLICE-2', 'SLICE-10', 'SLICE-1']) {
      const folder = join(root, 'project-hub', 'delivery', 'slices', id);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'index.md'), `# Dossier — ${id}\n\n- **ID:** ${id}\n`);
    }
    const r = await v1Adapter.parseProject(root, 'P');
    expect(r.slices.map((s) => s.localId)).toEqual(['~project', 'SLICE-1', 'SLICE-2', 'SLICE-10']);
  });

  it('item 13: zero-padded ids keep the same order as before (unaffected by numeric compare)', async () => {
    const root = tmpDir('af-hub-');
    for (const id of ['SLICE-002', 'SLICE-010', 'SLICE-001']) {
      const folder = join(root, 'project-hub', 'delivery', 'slices', id);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'index.md'), `# Dossier — ${id}\n\n- **ID:** ${id}\n`);
    }
    const r = await v1Adapter.parseProject(root, 'P');
    expect(r.slices.map((s) => s.localId)).toEqual(['~project', 'SLICE-001', 'SLICE-002', 'SLICE-010']);
  });
});

describe('inferStage', () => {
  const none = new Set<string>();
  it('prefers an explicit S-code in Scope / Stage', () => {
    expect(inferStage('delivery · S14a Implementation', [], new Set(['design.md']))).toBe('S14a');
  });
  it('then the first open gate row — the gate the slice is still in front of', () => {
    expect(inferStage('delivery · —', [{ name: 'Technical Done → Tech Lead', int: 'INT-1', appr: null, open: true }], none)).toBe('S14');
    expect(inferStage('delivery · —', [{ name: 'Technical Design', int: null, appr: null, open: true }], none)).toBe('S10');
  });
  it('a template with every gate pre-filled Open reads the earliest one, not Technical Done', () => {
    const gate = (name: string, open: boolean) => ({ name, int: null, appr: open ? null : 'APPR-1', open });
    expect(inferStage('delivery · —', [gate('Delivery Scope/Ready → PO/PM', true), gate('Technical Design → Tech Lead', true), gate('Technical Done → Tech Lead', true)], none)).toBe('S9');
    expect(inferStage('delivery · —', [gate('Delivery Scope/Ready → PO/PM', false), gate('Technical Design → Tech Lead', false), gate('Technical Done → Tech Lead', true)], none)).toBe('S14');
  });
  it('then the files present', () => {
    expect(inferStage('—', [], new Set(['code.md', 'design.md']))).toBe('S14a');
    expect(inferStage('—', [], new Set(['design.md']))).toBe('S10');
  });
  it('otherwise null', () => {
    expect(inferStage('construction', [], none)).toBeNull();
  });
});

describe('v1 adapter — gate requests', () => {
  it('raises one gate per open gate-request, attached to the dossier it names', async () => {
    const r = await v1Adapter.parseProject(HUB, 'P');
    const byId = (id: string) => r.gates.find((g) => g.source.includes(id))!;
    expect(r.gates).toHaveLength(2);
    expect(byId('INT-0107')).toMatchObject({ sliceId: 'P:SLICE-010', options: ['Approve', 'Request changes'] });
    expect(byId('INT-0107').text).toBe('INT-0107 — Restructure Asset Type / Type Code\nApprove the Technical Design for SLICE-010?');
    expect(byId('INT-0111')).toMatchObject({ sliceId: 'P:~project', options: ['Approve as shown', 'Approve with a different role or scope', 'Do not add'] });
  });

  it('ignores malformed interaction records, non-gates, answered gates and legacy/', async () => {
    const r = await v1Adapter.parseProject(HUB, 'P');
    expect(r.gates.map((g) => g.source.split('/').pop())).toEqual(expect.not.arrayContaining([
      'INT-0100-answered.md', 'INT-0105-question.md', 'INT-0106-broken.md', 'INT-0001-old.md',
    ]));
  });

  it('defaults options to approve/reject and caps the text', () => {
    const g = parseGateRequest(`# Interaction — T\n\n- **ID:** INT-9\n- **Status:** Open\n- **Kind:** gate-request\n\n## Question\n\n${'x'.repeat(3000)}\n`, '/x')!;
    expect(g.options).toEqual(['approve', 'reject']);
    expect(g.text.length).toBeLessThanOrEqual(1000);
    expect(parseGateRequest('- **ID:** INT-9\n- **Status:** Answered\n- **Kind:** gate-request', '/x')).toBeNull();
  });
});
