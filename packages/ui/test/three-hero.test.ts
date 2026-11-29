// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import * as THREE from 'three';
import { GUNDAM, ROCKET_ORDER } from '../src/three/rig.ts';
import { HERO_PROFILE } from '../src/three/heroes.ts';
import { heroGroups, makeHero, makeRocket, rocketGroups } from '../src/three/actors/rocket.ts';
import { loadHero, saveHero, HERO_KEY } from '../src/three/hero.ts';
import { gundamTemplate, template } from './helpers/three-fakes.ts';

const G = { ...HERO_PROFILE.gundam, smallMaxTris: 100 };

describe('hero choice (spec decision 1)', () => {
  beforeEach(() => localStorage.clear());
  it('defaults to rocket, remembers gundam, reads junk as rocket', () => {
    expect(loadHero()).toBe('rocket');
    saveHero('gundam'); expect(loadHero()).toBe('gundam'); expect(localStorage.getItem(HERO_KEY)).toBe('gundam');
    localStorage.setItem(HERO_KEY, 'zaku'); expect(loadHero()).toBe('rocket');
  });
});

describe('hero profiles (spec §4)', () => {
  it('rocket profile = the old rocket groups', () => {
    expect(heroGroups(template(), HERO_PROFILE.rocket)).toEqual(rocketGroups(template()));
    expect(heroGroups(template(), HERO_PROFILE.rocket).groups.slice(0, ROCKET_ORDER.length).map((g) => g[0])).toEqual(ROCKET_ORDER.map((g) => g[0]));
  });
  it('gundam byHeight: feet first, head after body, back gear last, the trim joins the body band', () => {
    const { groups } = heroGroups(gundamTemplate(), G);
    const firsts = groups.map((g) => g[0]);
    expect(firsts.slice(0, 2).sort()).toEqual([5, 6]);
    expect(firsts.indexOf(9)).toBeLessThan(firsts.indexOf(3)); expect(firsts.indexOf(3)).toBeLessThan(firsts.indexOf(19));
    expect(firsts.at(-1)).toBe(2);
    expect(groups.find((g) => g.includes(40))![0]).toBe(3);
    expect(new Set(groups.flat()).size).toBe(7);
  });
  it('gundam is turned by its yaw: the back sword sits behind (−z) in hero space', () => {
    const h = makeHero(gundamTemplate(), G); h.setParts(6);
    const box = new THREE.Box3().setFromObject(h.part(6));   // 6 groups (5,6,9,3+40,19,2), n = 6 ⇒ one group per task: task 6 = the sword
    expect(box.getCenter(new THREE.Vector3()).z).toBeLessThan(-0.1);
  });
  it('gundam jets: one per foot near y = 0, not "main"; rocket jets = its nozzles', () => {
    const j = makeHero(gundamTemplate(), G).jets();
    expect(j).toHaveLength(2);
    for (const p of j) { expect(p.pos.y).toBeCloseTo(0, 2); expect(p.main).toBe(false); expect(p.r).toBe(GUNDAM.footR); expect(p.len).toBeCloseTo(GUNDAM.hoverH * 1.3, 6); }
    expect(GUNDAM.footR).toBeCloseTo(0.055, 3);
    expect(Math.sign(j[0].pos.x)).not.toBe(Math.sign(j[1].pos.x));
    expect(makeRocket(template()).jets()).toEqual(makeRocket(template()).nozzles());
  });
  it('no feet found → no jets (no throw)', () => {
    const g = new THREE.Group(); const m = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1, 8, 8, 8), new THREE.MeshStandardMaterial()); m.name = 'tripo_part_0'; m.position.y = 0.5; g.add(m); g.updateMatrixWorld(true);
    expect(makeHero(g, G).jets().length).toBeLessThan(2);
  });
  it('any task count maps every task to a chunk (n = 1 and n = 60)', () => {
    const h = makeHero(gundamTemplate(), G);
    for (const n of [1, 60]) { h.setParts(n); for (let i = 1; i <= n; i++) expect(h.chunkOf(i)).toBeGreaterThanOrEqual(0); }
  });
});
