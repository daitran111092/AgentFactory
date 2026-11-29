// Floor projectors, converging beams and review scan ring — ported from hologram.html (emitters + beams)
// and arm.html (setScanner). Beam/ring positions are in the root's local space.
import * as THREE from 'three';

export interface Projector {
  root: THREE.Group; beams(targets: THREE.Vector3[] | null): void; ring(y: number | null, radius: number, color: string): void;
  /** Up to MAX_RINGS scan rings, each at its own x / z (parallel lanes); `ring(y, r, c)` is one centred entry. */
  rings(list: RingSpec[]): void;
  /** Eyes flicker out of phase while projecting (clock `t`), dim otherwise (null) — hologram.html. */
  glow(t: number | null): void;
  /** Move the eyes (root frame); extra entries are ignored. */
  setEyes(eyes: THREE.Vector3[]): void;
  dispose(): void;
}

export interface BeamColors {
  eye: [number, number, number];
  land: [number, number, number];
}

export const BEAMS = 120;
/** Beams start this far above their eye (a target at eye + lift = a zero-length beam). */
export const BEAM_LIFT = 0.02;
export const MAX_RINGS = 3;
export interface RingSpec { x: number; z: number; y: number; radius: number; color: string }
/** Beam vertex colours (linear rgb): dim teal at the projector eye → bright teal #5eead4 (≈ its linear rgb) where it lands (ref-holo-grid), never white. */
const BEAM: BeamColors = { eye: [0.01, 0.12, 0.1], land: [0.12, 0.8, 0.66] };
/** Drone work beams (spec §6): warm white #FFF3C4 at the eye → #FDE68A where it lands (linear rgb). */
export const WARM_BEAM: BeamColors = { eye: [0.3, 0.27, 0.17], land: [0.98, 0.79, 0.25] };
const LIFT = new THREE.Vector3(0, 0.017, 0);

export function makeProjector(eyes: THREE.Vector3[], colors: BeamColors = BEAM): Projector {
  const root = new THREE.Group();
  const disposables: { dispose(): void }[] = [];
  const track = <T extends { dispose(): void }>(x: T): T => { disposables.push(x); return x; };

  const at = eyes.map((e) => e.clone());
  const glowGeo = track(new THREE.CircleGeometry(0.035, 24));
  const glowMats = at.map(() => track(new THREE.MeshBasicMaterial({ color: '#a7f3eb', transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending })));
  const glows = at.map((e, i) => {
    const g = new THREE.Mesh(glowGeo, glowMats[i]); g.userData.eye = true; g.rotation.x = -Math.PI / 2; g.position.copy(e).add(LIFT); root.add(g); return g;
  });

  const beamGeo = track(new THREE.BufferGeometry());
  const bPos = new Float32Array(BEAMS * 6), bCol = new Float32Array(BEAMS * 6);
  beamGeo.setAttribute('position', new THREE.BufferAttribute(bPos, 3));
  beamGeo.setAttribute('color', new THREE.BufferAttribute(bCol, 3));
  const beamLines = new THREE.LineSegments(beamGeo, track(new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false })));
  beamLines.frustumCulled = false; beamLines.visible = false; root.add(beamLines);

  const ringGeo = track(new THREE.TorusGeometry(1, 0.006, 8, 96));
  const discGeo = track(new THREE.CircleGeometry(1, 64));
  const ringPool = Array.from({ length: MAX_RINGS }, () => {
    const ringMat = track(new THREE.MeshBasicMaterial({ color: '#60A5FA', transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    const ring = new THREE.Mesh(ringGeo, ringMat); ring.rotation.x = Math.PI / 2; ring.visible = false; root.add(ring);
    const discMat = track(new THREE.ShaderMaterial({
      uniforms: { col: { value: new THREE.Color('#60A5FA') }, a: { value: 1 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: `varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`,
      fragmentShader: `uniform vec3 col; uniform float a; varying vec2 vP; void main(){ float r = length(vP); gl_FragColor = vec4(col, smoothstep(.6, 1., r) * a * .5); }`,
    }));
    const disc = new THREE.Mesh(discGeo, discMat); disc.rotation.x = -Math.PI / 2; disc.visible = false; root.add(disc);
    return { ring, ringMat, disc, discMat };
  });
  const rings = (list: RingSpec[]) => ringPool.forEach((r, j) => {
    const s = list[j];
    r.ring.visible = r.disc.visible = !!s;
    if (!s) return;
    r.ring.position.set(s.x, s.y, s.z); r.ring.scale.setScalar(s.radius);
    r.disc.position.set(s.x, s.y, s.z); r.disc.scale.setScalar(s.radius);
    r.ringMat.color.set(s.color); r.discMat.uniforms.col.value.set(s.color);
  });

  return {
    root,
    beams(targets) {
      beamLines.visible = !!targets && targets.length > 0;
      if (!beamLines.visible || !targets || at.length === 0) { beamLines.visible = false; return; }
      for (let i = 0; i < BEAMS; i++) {
        const e = at[i % at.length], tg = targets.length >= BEAMS ? targets[i] : targets[Math.floor(Math.random() * targets.length)];
        bPos.set([e.x, e.y + BEAM_LIFT, e.z, tg.x, tg.y, tg.z], i * 6);
        const k = 0.25 + Math.random() * 0.75;
        bCol.set([colors.eye[0] * k, colors.eye[1] * k, colors.eye[2] * k, colors.land[0] * k, colors.land[1] * k, colors.land[2] * k], i * 6);   // dim at the eye, bright where it lands
      }
      beamGeo.attributes.position.needsUpdate = true; beamGeo.attributes.color.needsUpdate = true;
    },
    rings,
    ring(y, radius, color) { rings(y === null ? [] : [{ x: 0, z: 0, y, radius, color }]); },
    glow(t) { glowMats.forEach((m, i) => { m.opacity = t === null ? 0.25 : 0.7 + 0.3 * Math.sin(t * 30 + at[i].x * 9 + i * 2.1); }); },
    setEyes(next) { next.forEach((e, i) => { at[i]?.copy(e); glows[i]?.position.copy(e).add(LIFT); }); },
    dispose() { for (const d of disposables) d.dispose(); },
  };
}
