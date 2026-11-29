import { t, HUB_ZONE, UNZONED, type Slice, type ZoneDTO } from '@af/shared';
import type { ZoneAlias } from '../store/repo.ts';

export const rawZoneOf = (s: Slice): string => (s.kind === 'project' ? HUB_ZONE : s.productKey ?? UNZONED);

/** Sets zoneKey on v1 slices from their raw product and the project's aliases (spec map-v1 §4). */
export function resolveZones(slices: Slice[], aliases: ZoneAlias[]): Slice[] {
  const by = new Map(aliases.map((a) => [a.rawKey, a]));
  return slices.map((s) => {
    if (!s.kind) return s;
    const raw = rawZoneOf(s);
    const zoneKey = raw === HUB_ZONE ? HUB_ZONE : by.get(raw)?.zoneKey ?? raw;
    return s.zoneKey === zoneKey ? s : { ...s, zoneKey };
  });
}

export function zonesOf(projectId: string, slices: Slice[], aliases: ZoneAlias[]): ZoneDTO[] {
  const raws = new Map<string, Set<string>>();
  for (const s of slices) {
    if (!s.kind || !s.zoneKey || s.zoneKey === HUB_ZONE) continue;
    (raws.get(s.zoneKey) ?? raws.set(s.zoneKey, new Set()).get(s.zoneKey)!).add(rawZoneOf(s));
  }
  const labelOf = (key: string): string =>
    aliases.find((a) => a.zoneKey === key && a.label)?.label ?? (key === UNZONED ? t('zone.unzoned') : key);
  return [...raws.entries()]
    .map(([key, set]) => ({ id: `${projectId}:${key}`, projectId, key, label: labelOf(key), rawKeys: [...set].sort() }))
    // Unzoned stays first whatever its label sorts as. Old label 'Chưa phân zone' sorted by 'C', so it led for every
    // label typical here (ALPHA, Invoice, Web Portal); only labels like AI/API/Billing used to precede it.
    .sort((a, b) => Number(b.key === UNZONED) - Number(a.key === UNZONED) || a.label.localeCompare(b.label));
}
