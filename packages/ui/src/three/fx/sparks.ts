// Weld sparks — ported from arm.html (emitSparks / stepSparks). `a` attribute = remaining life 0..1.
import * as THREE from 'three';

export interface Sparks { points: THREE.Points; emit(at: THREE.Vector3, n: number): void; step(dt: number): void; dispose(): void }

export function makeSparks(max = 500): Sparks {
  const pos = new Float32Array(max * 3), vel = new Float32Array(max * 3), life = new Float32Array(max).fill(-1), al = new Float32Array(max);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('a', new THREE.BufferAttribute(al, 1));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `attribute float a; varying float vA; void main(){ vA = a; vec4 mv = modelViewMatrix * vec4(position,1.); gl_PointSize = (2. + 3.*a) * (2.2 / -mv.z) * 1.5; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying float vA; void main(){ if (vA <= 0.) discard; float r = length(gl_PointCoord - .5); gl_FragColor = vec4(mix(vec3(1.,.45,.1), vec3(1.,.95,.7), vA), smoothstep(.5,.0,r) * vA); }`,
  });
  const points = new THREE.Points(geo, mat); points.frustumCulled = false;
  let next = 0;
  return {
    points,
    emit(p, n) {
      for (let k = 0; k < n; k++) {
        const i = next; next = (next + 1) % max; const a = Math.random() * Math.PI * 2, u = Math.random();
        pos.set([p.x, p.y, p.z], i * 3); vel.set([Math.cos(a) * (0.3 + u), 0.2 + Math.random() * 0.8, Math.sin(a) * (0.3 + u)], i * 3);
        life[i] = 0; al[i] = 1;
      }
      geo.attributes.a.needsUpdate = true;
    },
    step(dt) {
      for (let i = 0; i < max; i++) {
        if (life[i] < 0) { al[i] = 0; continue; }
        life[i] += dt; const L = life[i] / 0.55; if (L >= 1) { life[i] = -1; al[i] = 0; continue; }
        vel[i * 3 + 1] -= 3.2 * dt; for (let k = 0; k < 3; k++) pos[i * 3 + k] += vel[i * 3 + k] * dt;
        if (pos[i * 3 + 1] < 0.005) { pos[i * 3 + 1] = 0.005; vel[i * 3 + 1] *= -0.3; }
        al[i] = 1 - L;
      }
      geo.attributes.position.needsUpdate = true; geo.attributes.a.needsUpdate = true;
    },
    dispose() { geo.dispose(); mat.dispose(); },
  };
}
