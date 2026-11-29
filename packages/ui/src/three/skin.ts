export type Skin = '2d' | '3d';
export const SKIN_KEY = 'af.workflow.skin';
/** One choice for every session (spec decision 1); anything unexpected reads as 2D. */
export function loadSkin(): Skin { try { return localStorage.getItem(SKIN_KEY) === '3d' ? '3d' : '2d'; } catch { return '2d'; } }
export function saveSkin(s: Skin): void { try { localStorage.setItem(SKIN_KEY, s); } catch { /* storage unavailable */ } }
