// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { HEROES, HERO_PROFILE, heroOf, isHeroKey, type HeroProfile } from '../src/three/heroes.ts';
import { loadHero, saveHero, HERO_KEY } from '../src/three/hero.ts';
import { droneSectors, droneSpot } from '../src/three/actors/drone.ts';
import { ASSET_URL, TOWER, TOWER_SCALE } from '../src/three/rig.ts';
import { poseOf } from '../src/three/director.ts';

describe('hero registry (spec §2-3)', () => {
  beforeEach(() => localStorage.clear());
  it('unique keys, every entry labelled, toggle order rocket first', () => {
    expect(new Set(HEROES.map((h) => h.key)).size).toBe(HEROES.length);
    for (const h of HEROES) { expect(h.label).toBeTruthy(); expect(h.icon).toBeTruthy(); expect(h.finishLabel).toBeTruthy(); expect(HERO_PROFILE[h.key as keyof typeof HERO_PROFILE]).toBe(h); }
    expect(HEROES[0].key).toBe('rocket');
  });
  it('unknown keys read as the first hero; any registry key is remembered', () => {
    expect(heroOf('zaku')).toBe(HEROES[0]); expect(heroOf(null)).toBe(HEROES[0]); expect(isHeroKey('zaku')).toBe(false);
    localStorage.setItem(HERO_KEY, 'zaku'); expect(loadHero()).toBe('rocket');
    for (const h of HEROES) { saveHero(h.key as never); expect(loadHero()).toBe(h.key); }
  });
  it('in-place poses follow the profile flag, not the key', () => {
    for (const h of HEROES) expect(poseOf({ k: 'weld', task: 1, layer: 'clay' }, 0.4, 0, h.key as never).layout).toBe(h.build === 'inPlace' ? 'home' : 'single');
  });
  it('drones keep to a custom radius band', () => {
    const perches = TOWER.eyes.map(([x, y, z]) => new THREE.Vector3(x, y, z).multiplyScalar(TOWER_SCALE));
    const s = droneSectors(perches), v = new THREE.Vector3(), box = new THREE.Box3(new THREE.Vector3(-0.1, 0.3, -0.1), new THREE.Vector3(0.1, 0.6, 0.1));
    for (let i = 0; i < 2000; i++) for (let j = 0; j < 4; j++) { droneSpot(j, i * 0.05, s[j], box, v, -Infinity, false, [0.6, 0.85]); const r = Math.hypot(v.x, v.z); expect(r).toBeGreaterThanOrEqual(0.6 - 1e-9); expect(r).toBeLessThanOrEqual(0.85 + 1e-9); }
  });
  it('each hero model URL lives in its profile; ASSET_URL keeps only shared / crew assets (final review #3)', () => {
    for (const h of HEROES) { expect(h.model).toBe(`/3d/${h.key}.glb`); expect(Object.keys(ASSET_URL)).not.toContain(h.key); }
    expect(Object.keys(ASSET_URL).sort()).toEqual(['arm', 'drone', 'engineer', 'tower']);
  });
  it('every entry uses an allowed flag combination (final review #4)', () => {
    const ok = (h: HeroProfile) => h.build === 'pad' ? h.crew === 'arms' && h.ending === 'tower'
      : h.crew === 'drones' && h.ending === 'hover' && h.jets.kind === 'feet' && typeof h.hoverH === 'number';
    for (const h of HEROES) expect(ok(h), h.key).toBe(true);
    expect(ok({ ...HEROES[0], build: 'pad', crew: 'drones' })).toBe(false);    // the check itself rejects a mismatch
    expect(ok({ ...HERO_PROFILE.destiny, ending: 'tower' })).toBe(false);
  });
  it('no hero key comparisons / switches / lookups left in src (spec §1)', () => {
    // A line unit's kind / map node shape 'rocket' (u.kind === 'rocket', n.shape === 'rocket') is not a hero key.
    const unitFile = /\/(line\/line-scene\.ts|line\/draw\.ts|components\/LineUnitPanel\.tsx)$/;
    const unitKind = /\b(kind|shape)\s*===\s*'rocket'/g;
    const k = HEROES.map((h) => h.key).join('|');
    const bad = new RegExp(`(===|!==)\\s*'(${k})'|'(${k})'\\s*(===|!==)|case\\s+'(${k})'|\\[\\s*'(${k})'\\s*\\]|Record<\\s*'(${k})'`);
    for (const t of ["x === 'destiny'", "'gundam' !== x", "case 'rocket':", "P['destiny']", "Record<'gundam' | 'x', n>"]) expect(bad.test(t), t).toBe(true);
    expect(bad.test("u.kind === 'idea'")).toBe(false);
    const root = join(dirname(fileURLToPath(import.meta.url)), '../src'); const hits: string[] = [];   // jsdom's URL is not node's: resolve as a path
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(f) && !p.replaceAll('\\', '/').endsWith('/three/heroes.ts') && bad.test(readFileSync(p, 'utf8').replace(unitFile.test(p.replaceAll('\\', '/')) ? unitKind : /(?!)/g, ''))) hits.push(p); } };
    walk(root); expect(hits).toEqual([]);
  });
});
