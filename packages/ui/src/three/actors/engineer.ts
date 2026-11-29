// Engineer actor (index.html): Mixamo-rigged clone with an AnimationMixer and 0.35 s cross-fades.
import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { ENGINEER_CLIPS } from '../rig.ts';
import { turnToward } from '../layout.ts';

type Mode = 'idle' | 'wait' | 'walk' | 'cheer';
export interface EngineerActor { root: THREE.Object3D; update(dt: number, faceYaw: number, mode: Mode, still?: boolean): void; dispose(): void }

const FADE = 0.35, TURN = 2;

export function makeEngineer(gltf: GLTF, scale = 0.36): EngineerActor {
  const root = cloneSkinned(gltf.scene);                        // geometry/materials stay shared with the template
  root.scale.setScalar(scale);
  const mixer = new THREE.AnimationMixer(root);
  const actions = new Map<Mode, THREE.AnimationAction>();
  for (const mode of Object.keys(ENGINEER_CLIPS) as Mode[]) {
    const clip = THREE.AnimationClip.findByName(gltf.animations, ENGINEER_CLIPS[mode]);
    if (!clip) continue;
    const a = mixer.clipAction(clip);
    if (mode === 'cheer') { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
    actions.set(mode, a);
  }
  let requested: Mode | null = null, playing: Mode | null = null;
  const play = (mode: Mode) => {
    const next = actions.get(mode); if (!next || playing === mode && mode !== 'cheer') return;
    const prev = playing ? actions.get(playing) : undefined;
    if (prev === next && mode !== 'cheer') { playing = mode; return; }   // modes sharing a clip (idle ⇄ wait) keep it going
    next.reset().setEffectiveWeight(1).fadeIn(FADE).play();
    if (prev && prev !== next) prev.fadeOut(FADE);
    playing = mode;
  };
  const onFinished = (e: { action?: THREE.AnimationAction }) => { if (e.action === actions.get('cheer') && requested === 'cheer') play('idle'); };
  mixer.addEventListener('finished', onFinished as never);

  return {
    root,
    update(dt, faceYaw, mode, still = false) {
      if (still) {                                                // reduced motion (spec §6): one held frame, no fades
        if (mode !== requested) {
          requested = mode; mixer.stopAllAction();
          const a = actions.get(mode); a?.reset().setEffectiveWeight(1).play(); playing = a ? mode : null;
          mixer.update(0);
        }
        root.rotation.y = faceYaw; return;
      }
      if (mode !== requested) { requested = mode; play(mode); }  // a finished cheer returns to idle on its own
      mixer.update(dt);
      root.rotation.y = turnToward(root.rotation.y, faceYaw, TURN * dt);
    },
    dispose() { mixer.removeEventListener('finished', onFinished as never); mixer.stopAllAction(); mixer.uncacheRoot(root); root.removeFromParent(); },
  };
}
