import { describe, it, expect } from 'vitest';
import type { Slice } from '@af/shared';
import { resolveZones, zonesOf } from '../../src/world/zones.ts';

const s = (localId: string, over: Partial<Slice> = {}): Slice => ({
  id: `P:${localId}`, localId, projectId: 'P', title: localId, lifecycle: 'unknown', lifecycleRaw: '', currentStage: null,
  nextHumanGate: null, components: [], branch: null, source: '', hasPendingGate: false, kind: 'slice', productKey: null, zoneKey: null, gates: [], ...over,
});
const slices = [
  s('~project', { kind: 'project' }), s('SLICE-001', { productKey: 'invoice-app' }), s('SLICE-002', { productKey: 'notifications-app' }),
  s('SLICE-010', { productKey: 'sales-core' }), s('SLICE-012'),
];

describe('zones', () => {
  it('without aliases each raw product is its own zone; no product ⇒ Chưa phân zone; project slice ⇒ hub', () => {
    const r = resolveZones(slices, []);
    expect(r.map((x) => x.zoneKey)).toEqual(['~hub', 'invoice-app', 'notifications-app', 'sales-core', '~unzoned']);
    expect(zonesOf('P', r, []).map((z) => [z.key, z.label, z.rawKeys])).toEqual([
      ['~unzoned', 'Chưa phân zone', ['~unzoned']],
      ['invoice-app', 'invoice-app', ['invoice-app']],
      ['notifications-app', 'notifications-app', ['notifications-app']],
      ['sales-core', 'sales-core', ['sales-core']],
    ]);
  });

  it('merges and renames through aliases', () => {
    const aliases = [
      { rawKey: 'invoice-app', zoneKey: 'invoice-app', label: 'Invoice' },
      { rawKey: 'notifications-app', zoneKey: 'invoice-app', label: 'Invoice' },
      { rawKey: 'sales-core', zoneKey: 'sales-core', label: 'SALES' },
    ];
    const r = resolveZones(slices, aliases);
    expect(r.find((x) => x.localId === 'SLICE-002')!.zoneKey).toBe('invoice-app');
    expect(zonesOf('P', r, aliases)).toEqual([
      { id: 'P:~unzoned', projectId: 'P', key: '~unzoned', label: 'Chưa phân zone', rawKeys: ['~unzoned'] },
      { id: 'P:invoice-app', projectId: 'P', key: 'invoice-app', label: 'Invoice', rawKeys: ['invoice-app', 'notifications-app'] },
      { id: 'P:sales-core', projectId: 'P', key: 'sales-core', label: 'SALES', rawKeys: ['sales-core'] },
    ]);
  });

  it('leaves v0.8 slices (no kind) untouched', () => {
    const v08 = { ...s('SLICE-main'), kind: undefined, zoneKey: undefined, productKey: undefined };
    expect(resolveZones([v08], [])[0]).toBe(v08);
    expect(zonesOf('P', [v08], [])).toEqual([]);
  });
});
