import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { makeEngineer } from '../src/three/actors/engineer.ts';
import { engineerScale, ROCKET_H } from '../src/three/layout.ts';

const clip = (name: string, d: number) => new THREE.AnimationClip(name, d, [new THREE.NumberKeyframeTrack('.position[x]', [0, d], [0, 0])]);
const fake = () => ({ scene: new THREE.Group(), animations: [clip('idle', 1), clip('wait', 1), clip('walk', 1), clip('dance_04', 0.3)] }) as unknown as GLTF;

describe('engineer', () => {
  it('a cheer ending after a newer mode was requested does not override it', () => {
    const acts: Record<string, THREE.AnimationAction> = {};
    const orig = THREE.AnimationMixer.prototype.clipAction;
    const spy = vi.spyOn(THREE.AnimationMixer.prototype, 'clipAction').mockImplementation(function (this: THREE.AnimationMixer, c: THREE.AnimationClip) {
      const a = orig.call(this, c); acts[c.name] = a; return a;
    } as never);
    const e = makeEngineer(fake());
    spy.mockRestore();
    e.update(0.1, 0, 'cheer'); e.update(0.1, 0, 'walk');
    for (let i = 0; i < 4; i++) e.update(0.1, 0, 'walk');    // cheer (0.3 s) reaches its end while fading out
    expect(acts.dance_04.time).toBeGreaterThanOrEqual(0.3 - 1e-6);
    expect(acts.walk.getEffectiveWeight()).toBeCloseTo(1);
    expect(acts.wait.isRunning()).toBe(false);                // nothing went back to the rest pose
    e.dispose();
  });
  it('still (reduced motion): one held frame, no mixer time, faces the stage at once', () => {
    const acts: Record<string, THREE.AnimationAction> = {};
    const orig = THREE.AnimationMixer.prototype.clipAction;
    const spy = vi.spyOn(THREE.AnimationMixer.prototype, 'clipAction').mockImplementation(function (this: THREE.AnimationMixer, c: THREE.AnimationClip) {
      const a = orig.call(this, c); acts[c.name] = a; return a;
    } as never);
    const e = makeEngineer(fake());
    spy.mockRestore();
    for (let i = 0; i < 5; i++) e.update(0.1, 1.2, 'idle', true);
    expect(acts.wait.time).toBe(0);
    expect(acts.wait.getEffectiveWeight()).toBe(1);
    expect(e.root.rotation.y).toBeCloseTo(1.2);
    e.update(0.1, 1.2, 'walk', true);
    expect(acts.walk.time).toBe(0); expect(acts.walk.getEffectiveWeight()).toBe(1); expect(acts.wait.isRunning()).toBe(false);
    e.dispose();
  });
});

describe('engineer rest pose', () => {
  it('standing by uses the wait clip (never idle); idle ⇄ 👋 wait does not restart it', () => {
    const acts: Record<string, THREE.AnimationAction> = {};
    const orig = THREE.AnimationMixer.prototype.clipAction;
    const spy = vi.spyOn(THREE.AnimationMixer.prototype, 'clipAction').mockImplementation(function (this: THREE.AnimationMixer, c: THREE.AnimationClip) {
      const a = orig.call(this, c); acts[c.name] = a; return a;
    } as never);
    const e = makeEngineer(fake());
    spy.mockRestore();
    expect(acts.idle).toBeUndefined();
    for (let i = 0; i < 6; i++) e.update(0.1, 0, 'idle');
    expect(acts.wait.isRunning()).toBe(true);
    const t = acts.wait.time;
    e.update(0.1, 0, 'wait');
    expect(acts.wait.time).toBeCloseTo(t + 0.1, 5);                 // same clip keeps going, no reset
    e.dispose();
  });
});

describe('engineer size (spec decision 7)', () => {
  it('engineerScale(h, ROCKET_H) makes him a tenth of the rocket', () => {
    const g = fake(); const body = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.8, 0.3)); body.position.y = 0.9; g.scene.add(body);
    const box = new THREE.Box3().setFromObject(g.scene), h = box.max.y - box.min.y;
    const e = makeEngineer(g, engineerScale(h, ROCKET_H));
    e.root.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(e.root);
    expect(b.max.y - b.min.y).toBeCloseTo(0.098, 4);
    e.dispose();
  });
});
