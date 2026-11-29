/**
 * Roles of the Tripo parts (spec §3). Measured on the current exports; changing a model means re-measuring here
 * (scripts/build-3d-assets.mjs keeps part names). Units are model units before any scale.
 */
/** Shared / crew models; each hero's own GLB is its profile `model` (heroes.ts). */
export const ASSET_URL = { engineer: '/3d/engineer.glb', tower: '/3d/tower.glb', arm: '/3d/arm.glb', drone: '/3d/drone.glb' } as const;

/** Gundam (Tripo segmented, 78 parts): Y-up, height ≈ 1.0, feet at y = 0, faces −X raw → yaw π/2 faces content +z (the
 *  camera). Back gear (swords / gun / wings): centre z (after yaw) behind backZ, or wider than wideSpan; parts under
 *  smallMaxTris join the nearest body group. hoverH: how high it lifts off the pad at finish / ready; footR / footLen: each foot's flame (its length a bit over the gap,
 *  so it reaches the pad — the flame stops there). */
export const GUNDAM = { yaw: Math.PI / 2, backZ: -0.1, wideSpan: 0.5, smallMaxTris: 1000, hoverH: 0.12, footR: 0.055, footLen: 0.12 * 1.3, footBand: 0.15 } as const;

/** Drone (Tripo, one mesh): 1.0 wide, bottom at y = 0, eye looking +z at about (0, 0.45, 0.35). On the stage at `scale`;
 *  works between rMin..rMax from the pad axis, inside its own sector (clamp-angle Voronoi minus `margin` rad each side). */
export const DRONE = { scale: 0.14, eye: [0, 0.45, 0.35] as [number, number, number], rMin: 0.5, rMax: 0.75, margin: (10 * Math.PI) / 180, ease: 0.6 } as const;

/** Rocket: Y-up, height ≈ 0.98, nozzle bottom at y = 0. 14 groups in assembly order (engine first, nose last). */
export const ROCKET_ORDER: number[][] = [[2, 13, 14, 19], [9, 11, 12, 23], [10], [3], [4], [5], [0], [6], [8], [7], [1], [15, 17, 20], [16], [18]];
/** Groups whose height band adopts the rivets (parts under RIVET_MAX_TRIS triangles not listed above). */
export const ROCKET_BODY_GROUPS = [2, 3, 8, 9, 10, 12];
export const RIVET_MAX_TRIS = 150;
export const ROCKET_NOZZLE = 2;
export const ROCKET_THRUSTERS = [9, 11, 12, 23];

/** Launch tower (textured): the rocket at scale ROCKET_ON_PAD fits its pad centre (the hero scales the tower by TOWER_SCALE
 *  instead, keeping the rocket at model scale 1). `pad` is the centre disc; `padParts`
 *  is the whole round launch platform (disc, rim, clamps, lights, ramp). `eyes`: tops of the 4 yellow clamps on its rim,
 *  in tower model units. Both measured by scripts/measure-pad-eyes.mjs. */
export const TOWER = {
  pad: 26, padParts: [3, 4, 12, 13, 14, 15, 17, 18, 21, 22, 26, 27, 28, 30, 32, 34, 35, 39, 48, 57, 59, 64, 65, 66, 67, 69] as number[],
  ring: 4, crane: 10, hose: 20, connector: 24, tank: 5, decks: [8, 6, 7],
  eyes: [[0.3445, 0.1257, 0.2146], [-0.1073, 0.1242, -0.2618], [-0.0272, 0.1155, 0.2692], [0.3125, 0.1166, -0.2972]] as [number, number, number][],
} as const;
export const ROCKET_ON_PAD = 0.6;
/** The hero stage scales the tower instead of the rocket: the rocket stays at model scale 1 on the pad. */
export const TOWER_SCALE = 1 / ROCKET_ON_PAD;

/** Robot arm: lies in its XY plane facing +x; four moving groups nested at the joints, every other part is the base. */
export const ARM = {
  joints: { base: [-0.186, 0, 0], S: [-0.158, 0.375, 0], E: [-0.306, 0.738, 0], W: [0.175, 0.906, 0], tip: [0.432, 0.523, 0] } as Record<'base' | 'S' | 'E' | 'W' | 'tip', [number, number, number]>,
  turret: [3, 4, 80, 16, 19, 14, 6, 35, 29, 42, 47, 44, 77],
  lower: [28, 46, 55, 62, 66, 81, 31, 33, 36, 22, 43, 24, 57, 73, 79, 8],
  upper: [1, 48, 54, 10, 26, 39, 27, 45, 63, 74, 37, 75],
  fore: [17, 20, 53, 41, 11, 15, 65, 76, 49, 58, 51],
};

/** Engineer (Mixamo rig): clip names in engineer.glb. Standing by uses the `wait` clip too (the `idle` clip looked lifeless). */
export const ENGINEER_CLIPS = { idle: 'wait', wait: 'wait', walk: 'walk', cheer: 'dance_04' } as const;
