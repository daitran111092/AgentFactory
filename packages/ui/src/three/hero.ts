import { HEROES, isHeroKey, type HeroKey } from './heroes.ts';
export type Hero = HeroKey;
export const HERO_KEY = 'af.workflow.hero';
/** One choice for every session (spec decision 1); any registry key is kept, anything else reads as the first hero. */
export function loadHero(): Hero { try { const k = localStorage.getItem(HERO_KEY); return isHeroKey(k) ? k : (HEROES[0].key); } catch { return HEROES[0].key; } }
export function saveHero(h: Hero): void { try { localStorage.setItem(HERO_KEY, h); } catch { /* storage unavailable */ } }
