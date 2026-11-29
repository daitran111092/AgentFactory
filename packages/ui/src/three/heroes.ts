// Hero registry (spec §2-3): every buildable hero is one entry here; the 3D code branches on its profile, never its key.
import { t } from '@af/shared';
import { GUNDAM, RIVET_MAX_TRIS, ROCKET_BODY_GROUPS, ROCKET_NOZZLE, ROCKET_ORDER, ROCKET_THRUSTERS, ASSET_URL, DRONE } from './rig.ts';

export type HeroJets = { kind: 'nozzles'; main: number; thrusters: number[] } | { kind: 'feet'; band: number; r: number; len: number };
/**
 * Everything that differs between buildable heroes (spec §3). Behaviour branches on build / crew / ending / jets.kind.
 * `model` is the hero's own GLB URL (`/3d/<key>.glb`); `crewModel` a shared crew asset (ASSET_URL).
 * Allowed flag combinations (the director pairs them; a registry test rejects any other):
 *  - build 'pad'     ⇒ crew 'arms'   + ending 'tower' (jets usually 'nozzles');
 *  - build 'inPlace' ⇒ crew 'drones' + ending 'hover' + jets 'feet' + hoverH.
 */
export interface HeroProfile {
  key: string; label: string; icon: string;
  model: string; crewModel: string;
  height: number; yaw: number;
  order: number[][] | 'byHeight'; smallMaxTris: number; bodyGroups?: number[];
  gear?: { backZ: number; wideSpan: number };
  jets: HeroJets;
  crew: 'arms' | 'drones'; crewRadius?: [number, number];
  build: 'pad' | 'inPlace';
  ending: 'tower' | 'hover'; hoverH?: number;
  finishLabel: string;
}
export const HERO_PROFILE = {
  rocket: { key: 'rocket', label: 'Rocket', icon: '🚀', model: '/3d/rocket.glb', crewModel: ASSET_URL.arm, height: 0.98, yaw: 0,
    order: ROCKET_ORDER, smallMaxTris: RIVET_MAX_TRIS, bodyGroups: ROCKET_BODY_GROUPS,
    jets: { kind: 'nozzles', main: ROCKET_NOZZLE, thrusters: ROCKET_THRUSTERS }, crew: 'arms', build: 'pad', ending: 'tower', get finishLabel() { return t('three.finishPad'); } },
  gundam: { key: 'gundam', label: 'Gundam', icon: '🤖', model: '/3d/gundam.glb', crewModel: ASSET_URL.drone, height: 1.0, yaw: GUNDAM.yaw,
    order: 'byHeight', smallMaxTris: GUNDAM.smallMaxTris, gear: { backZ: GUNDAM.backZ, wideSpan: GUNDAM.wideSpan },
    jets: { kind: 'feet', band: GUNDAM.footBand, r: GUNDAM.footR, len: GUNDAM.footLen }, crew: 'drones', crewRadius: [DRONE.rMin, DRONE.rMax], build: 'inPlace', ending: 'hover', hoverH: GUNDAM.hoverH, get finishLabel() { return t('three.finishTakeoff'); } },
  // Destiny (Tripo segmented, 164 parts, winged): height ≈ 1.0, feet at y = 0, already faces +z; wings are back gear, built late.
  // Its own numbers (not GUNDAM.*), so re-tuning the Gundam never moves Destiny (final review #2).
  destiny: { key: 'destiny', label: 'Destiny', icon: '🦅', model: '/3d/destiny.glb', crewModel: ASSET_URL.drone, height: 1.0, yaw: 0,
    order: 'byHeight', smallMaxTris: 1000, gear: { backZ: -0.1, wideSpan: 0.5 },
    jets: { kind: 'feet', band: 0.15, r: 0.055, len: 0.156 }, crew: 'drones', crewRadius: [0.6, 0.85], build: 'inPlace', ending: 'hover', hoverH: 0.12, get finishLabel() { return t('three.finishTakeoff'); } },
} satisfies Record<string, HeroProfile>;
export type HeroKey = keyof typeof HERO_PROFILE;
/** Toggle order (spec decision 1). */
export const HEROES: (HeroProfile & { key: HeroKey })[] = Object.values(HERO_PROFILE) as (HeroProfile & { key: HeroKey })[];   // each entry is filed under its own key
/** The profile of `key`; an unknown key reads as the first hero. */
export function heroOf(key: string | null | undefined): HeroProfile { return (HERO_PROFILE as Record<string, HeroProfile>)[key ?? ''] ?? HEROES[0]; }
export function isHeroKey(key: string | null | undefined): key is HeroKey { return !!key && Object.hasOwn(HERO_PROFILE, key); }
