// Nozzle flame cones + fire/smoke particles — ported from docs/mockups/rocket3d/index.html.
// Everything lives in the root's local space (parent the root to the ship/nozzle holder).
import * as THREE from 'three';

export interface Flame {
  root: THREE.Group;
  /** `drop`: how far the pad lies below the root origin (the Gundam's hover lift) — feet flames stop there and raise dust. */
  set(thrust: number, t: number, drop?: number): void;
  dispose(): void;
}
/** A jet: `main` = the double-cone main engine (default: the first one); `len` = its own flame length (the white-core double
 *  cone, e.g. a Gundam foot). Feet = every jet non-main (spec §5 finish / ready). */
export interface FlameJet { pos: THREE.Vector3; r: number; main?: boolean; len?: number }

function flameMat(c1: string, c2: string): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { t: { value: 0 }, c1: { value: new THREE.Color(c1) }, c2: { value: new THREE.Color(c2) } },
    vertexShader: `varying vec2 vUv; uniform float t;
      void main(){ vUv = uv; vec3 p = position; float w = sin(t*23.0 + p.y*14.0) * 0.012 * uv.y; p.x += w; p.z += w*0.7;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`,
    fragmentShader: `varying vec2 vUv; uniform vec3 c1, c2; uniform float t;
      void main(){ float fl = 0.82 + 0.18 * sin(t*47.0 + vUv.y*21.0);
        vec3 col = mix(c1, c2, smoothstep(0.0, 1.0, vUv.y));
        float a = pow(max(0.0, 1.0 - vUv.y), 1.6) * fl * 0.85;   // max: MSAA can shade past the edge (vUv.y > 1) → NaN
        gl_FragColor = vec4(col * fl, a); }`,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
}
function flameCone(r: number, c1: string, c2: string): THREE.Mesh {
  const g = new THREE.ConeGeometry(r, 1, 48, 40, true); g.rotateX(Math.PI); g.translate(0, -0.5, 0);
  return new THREE.Mesh(g, flameMat(c1, c2));
}

const FIRE = 700, SMOKE = 420;
/** Feet: the flickering orange glow each foot jet throws on the pad (additive, no light — a light would recompile materials). */
function padGlowMat(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { a: { value: 0 } }, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: `varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform float a; varying vec2 vP; void main(){ float r = length(vP); float g = smoothstep(1.0, 0.0, r);
      gl_FragColor = vec4(mix(vec3(1.0, 0.45, 0.1), vec3(1.0, 0.85, 0.5), g * g), g * g * a); }`,
  });
}

export function makeFlame(nozzles: FlameJet[]): Flame {
  const root = new THREE.Group();
  const cones: { mesh: THREE.Mesh; len: number; y: number }[] = [];
  const feet = nozzles.length > 0 && nozzles.every((nz) => nz.main === false);
  nozzles.forEach((nz, ni) => {
    const main = nz.main ?? ni === 0;   // first nozzle = main engine (double cone); the rest are thrusters
    const double = (len: number, core: number) => [{ r: nz.r * 1.25, c1: '#fde68a', c2: '#ef4444', len }, { r: nz.r * 0.7, c1: '#ffffff', c2: '#fb923c', len: core }];
    const specs = nz.len !== undefined ? double(nz.len, nz.len * (0.24 / 0.42)) : main ? double(0.42, 0.24) : [{ r: nz.r * 1.1, c1: '#fde68a', c2: '#f97316', len: 0.16 }];
    for (const s of specs) {
      const mesh = flameCone(s.r, s.c1, s.c2); mesh.position.copy(nz.pos); mesh.visible = false;
      root.add(mesh); cones.push({ mesh, len: s.len, y: nz.pos.y });
    }
  });
  const glowGeo = feet ? new THREE.CircleGeometry(1, 32) : null;
  const glows = feet ? nozzles.map((nz) => { const m = new THREE.Mesh(glowGeo!, padGlowMat()); m.rotation.x = -Math.PI / 2; m.scale.setScalar(nz.r * 2.6); m.visible = false; root.add(m); return m; }) : [];

  // Fire: additive particles shot out of the nozzles, yellow -> orange -> red as they age.
  const fPos = new Float32Array(FIRE * 3), fSize = new Float32Array(FIRE), fLifeA = new Float32Array(FIRE).fill(-1);
  const fVel = new Float32Array(FIRE * 3), fLife = new Float32Array(FIRE).fill(-1), fMax = new Float32Array(FIRE).fill(1);
  const fireGeo = new THREE.BufferGeometry();
  fireGeo.setAttribute('position', new THREE.BufferAttribute(fPos, 3));
  fireGeo.setAttribute('size', new THREE.BufferAttribute(fSize, 1));
  fireGeo.setAttribute('life', new THREE.BufferAttribute(fLifeA, 1));
  const fireMat = new THREE.ShaderMaterial({
    vertexShader: `attribute float size; attribute float life; varying float vL;
      void main(){ vL = life; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = size * (300.0 / -mv.z); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying float vL;
      void main(){ if (vL < 0.0) discard; float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.05, d);
        vec3 c = vL < 0.35 ? mix(vec3(1.0, 0.98, 0.85), vec3(1.0, 0.8, 0.25), vL / 0.35) : mix(vec3(1.0, 0.8, 0.25), vec3(0.95, 0.25, 0.1), (vL - 0.35) / 0.65);
        gl_FragColor = vec4(c, a * (1.0 - vL) * 0.9); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const fire = new THREE.Points(fireGeo, fireMat); fire.frustumCulled = false; root.add(fire);

  const sPos = new Float32Array(SMOKE * 3), sSize = new Float32Array(SMOKE), sAlpha = new Float32Array(SMOKE);
  const sVel = new Float32Array(SMOKE * 3), sLife = new Float32Array(SMOKE).fill(-1);
  const smokeGeo = new THREE.BufferGeometry();
  smokeGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
  smokeGeo.setAttribute('size', new THREE.BufferAttribute(sSize, 1));
  smokeGeo.setAttribute('alpha', new THREE.BufferAttribute(sAlpha, 1));
  const smokeMat = new THREE.ShaderMaterial({
    vertexShader: `attribute float size; attribute float alpha; varying float vA;
      void main(){ vA = alpha; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = size * (300.0 / -mv.z); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying float vA; void main(){ float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.0, d) * vA; gl_FragColor = vec4(vec3(0.78, 0.81, 0.88), a); }`,
    transparent: true, depthWrite: false,
  });
  const smoke = new THREE.Points(smokeGeo, smokeMat); smoke.frustumCulled = false; root.add(smoke);

  let fireNext = 0, smokeNext = 0, lastT: number | null = null;

  function emitFire(th: number, dt: number) {
    if (th < 0.02) return;
    for (const nz of nozzles) {
      const n = Math.ceil(th * nz.r * 4200 * dt);
      for (let k = 0; k < n; k++) {
        const i = fireNext; fireNext = (fireNext + 1) % FIRE;
        const a = Math.random() * Math.PI * 2, rr = Math.random() * nz.r * 0.7;
        fPos.set([nz.pos.x + Math.cos(a) * rr, nz.pos.y, nz.pos.z + Math.sin(a) * rr], i * 3);
        const sp = (0.9 + Math.random() * 0.8) * (0.4 + th);
        fVel.set([Math.cos(a) * 0.12, -sp, Math.sin(a) * 0.12], i * 3);
        fLife[i] = 0; fMax[i] = (0.16 + Math.random() * 0.14) * (0.5 + th * 0.6); fSize[i] = nz.r * (2.2 + Math.random());
      }
    }
  }
  function stepFire(dt: number, ground: number) {
    for (let i = 0; i < FIRE; i++) {
      if (fLife[i] < 0) { fLifeA[i] = -1; continue; }
      fLife[i] += dt; const L = fLife[i] / fMax[i];
      if (L >= 1 || fPos[i * 3 + 1] < ground) { fLife[i] = -1; fLifeA[i] = -1; continue; }   // feet: fire dies on the pad
      for (let k = 0; k < 3; k++) fPos[i * 3 + k] += fVel[i * 3 + k] * dt;
      fLifeA[i] = L; fSize[i] *= 1 + dt * 1.5;
    }
    fireGeo.attributes.position.needsUpdate = true; fireGeo.attributes.size.needsUpdate = true; fireGeo.attributes.life.needsUpdate = true;
  }
  function emitSmoke(x: number, y: number, z: number, n: number) {
    for (let k = 0; k < n; k++) {
      const i = smokeNext; smokeNext = (smokeNext + 1) % SMOKE;
      const a = Math.random() * Math.PI * 2, sp = 0.4 + Math.random() * 0.9;
      sPos.set([x + (Math.random() - 0.5) * 0.05, y, z + (Math.random() - 0.5) * 0.05], i * 3);
      sVel.set([Math.cos(a) * sp, 0.05 + Math.random() * 0.25, Math.sin(a) * sp], i * 3);
      sLife[i] = 0;
    }
  }
  function stepSmoke(dt: number) {
    for (let i = 0; i < SMOKE; i++) {
      if (sLife[i] < 0) { sAlpha[i] = 0; continue; }
      sLife[i] += dt; const L = sLife[i] / 2.4;
      if (L >= 1) { sLife[i] = -1; sAlpha[i] = 0; continue; }
      for (let k = 0; k < 3; k++) { sPos[i * 3 + k] += sVel[i * 3 + k] * dt; sVel[i * 3 + k] *= 1 - 1.6 * dt; }
      sSize[i] = 0.06 + L * 0.35; sAlpha[i] = (1 - L) * 0.55;
    }
    smokeGeo.attributes.position.needsUpdate = true; smokeGeo.attributes.size.needsUpdate = true; smokeGeo.attributes.alpha.needsUpdate = true;
  }

  return {
    root,
    set(thrust, t, drop = 0) {
      const dt = lastT === null ? 0 : Math.min(0.05, Math.max(0, t - lastT)); lastT = t;
      for (const f of cones) {
        f.mesh.visible = thrust > 0.01;
        const jitter = 1 + 0.08 * Math.sin(t * 37 + f.len * 50) + 0.05 * Math.sin(t * 59);
        const w = 0.6 + 0.5 * Math.min(1, thrust);
        const len = f.len * thrust * jitter;
        f.mesh.scale.set(w, feet ? Math.min(len, Math.max(0, f.y + drop)) : len, w);   // feet: the column stops on the pad
        (f.mesh.material as THREE.ShaderMaterial).uniforms.t.value = t;
      }
      emitFire(thrust, dt);
      if (feet) {                                                       // dust from every foot, where its flame hits the pad
        if (thrust > 0.5) for (const nz of nozzles) emitSmoke(nz.pos.x, -drop, nz.pos.z, Math.ceil(thrust * 4 * dt * 60 / 4));
        glows.forEach((g, i) => {
          g.visible = thrust > 0.01; g.position.set(nozzles[i].pos.x, -drop + 0.003, nozzles[i].pos.z);
          (g.material as THREE.ShaderMaterial).uniforms.a.value = Math.min(1, thrust) * (0.75 + 0.15 * Math.sin(t * 41 + i * 1.7) + 0.1 * Math.sin(t * 67 + i));
        });
      } else if (thrust > 0.6 && nozzles[0]) {
        const p = nozzles[0].pos; emitSmoke(p.x, p.y, p.z, Math.ceil(thrust * 4 * dt * 60 / 4));
      }
      stepFire(dt, feet ? -drop : -Infinity); stepSmoke(dt);
    },
    dispose() {
      for (const f of cones) { f.mesh.geometry.dispose(); (f.mesh.material as THREE.Material).dispose(); }
      glowGeo?.dispose(); for (const g of glows) (g.material as THREE.Material).dispose();
      fireGeo.dispose(); fireMat.dispose(); smokeGeo.dispose(); smokeMat.dispose();
    },
  };
}
