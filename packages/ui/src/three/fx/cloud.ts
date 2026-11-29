// Point cloud sampled on meshes — ported from docs/mockups/rocket3d/hologram.html (buildCloud).
import * as THREE from 'three';
import { MeshSurfaceSampler } from 'three/examples/jsm/math/MeshSurfaceSampler.js';

/** `scale`: point-size multiplier (cloudPointScale); omitted = unchanged. */
export interface Cloud { points: THREE.Points; set(form: number, reveal: number | null, t: number, scale?: number): void; dispose(): void }

/** Camera → rocket distance in hologram.html, whose point size the cloud matches. */
export const MOCKUP_CAM_DIST = 2.55;
/** Point-size multiplier: the pixel ratio (as hologram.html), grown when the camera is farther than the mockup's so points keep its on-screen size. */
export const cloudPointScale = (pixelRatio: number, camDist: number): number => pixelRatio * Math.max(1, camDist / MOCKUP_CAM_DIST);

const VERT = `
  attribute vec3 cloud; attribute float phase, seed; uniform float t, form, reveal, revealing, scale; varying float vA; varying float vHot;
  void main(){
    float d = smoothstep(0., 1., clamp(form*1.5 - seed*.5, 0., 1.));
    float sw = (1. - d) * t * .25; vec3 c = cloud; float cs = cos(sw), sn = sin(sw);
    c.xz = mat2(cs, -sn, sn, cs) * c.xz;
    vec3 p = mix(c, position, d);
    float drift = mix(.05, .003, d);
    p += vec3(sin(t*.7 + phase*6.28), cos(t*.9 + phase*4.1), sin(t*.6 + phase*3.3)) * drift;
    float tw = .25 + .75 * pow(.5 + .5*sin(t*(1.2 + seed*2.6) + phase*6.28), 3.);
    float h = (position.y - reveal) / .018; float hot = revealing * exp(-h*h);
    float vis = revealing > .5 ? max(smoothstep(reveal - .005, reveal + .03, position.y), step(seed, .025) * .5) : 1.;
    vA = tw * vis * (.55 + .45*d) + hot * .9; vHot = hot;
    vec4 mv = modelViewMatrix * vec4(p, 1.);
    gl_PointSize = (1.6 + 1.0 * hot) * scale * (2.2 / -mv.z);
    gl_Position = projectionMatrix * mv; }`;
const FRAG = `varying float vA; varying float vHot;
  void main(){ float r = length(gl_PointCoord - .5); if (r > .5) discard; float a = smoothstep(.5, 0., r) * vA;
    gl_FragColor = vec4(mix(vec3(.75, .97, 1.), vec3(1.), vHot), a); }`;

export function makeCloud(meshes: THREE.Mesh[], count: number): Cloud {
  const parts = meshes.map((m) => {
    const s = new MeshSurfaceSampler(m).build();
    return { m, s, area: s.distribution ? s.distribution[s.distribution.length - 1] : 1 };
  });
  const total = parts.reduce((a, p) => a + p.area, 0) || 1;
  const home = new Float32Array(count * 3), cloud = new Float32Array(count * 3);
  const phase = new Float32Array(count), seed = new Float32Array(count);
  const v = new THREE.Vector3(); let k = 0;
  parts.forEach((p, pi) => {
    const n = pi === parts.length - 1 ? count - k : Math.round((count * p.area) / total);
    for (let j = 0; j < n && k < count; j++, k++) {
      p.s.sample(v); v.applyMatrix4(p.m.matrixWorld); home.set([v.x, v.y, v.z], k * 3);
      // Nebula: a flattened, swirling disc around the middle.
      const r = 0.25 + Math.pow(Math.random(), 0.6) * 0.95, a = Math.random() * Math.PI * 2;
      cloud.set([Math.cos(a) * r, 0.5 + (Math.random() - 0.5) * 0.55 * (1.2 - r * 0.5), Math.sin(a) * r * 0.75], k * 3);
      phase[k] = Math.random(); seed[k] = Math.random();
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(home, 3));
  geo.setAttribute('cloud', new THREE.BufferAttribute(cloud, 3));
  geo.setAttribute('phase', new THREE.BufferAttribute(phase, 1));
  geo.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { t: { value: 0 }, form: { value: 0 }, reveal: { value: 0 }, revealing: { value: 0 }, scale: { value: 1 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, vertexShader: VERT, fragmentShader: FRAG,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  return {
    points,
    set(form, reveal, t, scale) {
      const u = mat.uniforms;
      u.form.value = form; u.t.value = t;
      if (scale !== undefined) u.scale.value = scale;
      if (reveal !== null) u.reveal.value = reveal;
      u.revealing.value = reveal === null ? 0 : 1;
    },
    dispose() { geo.dispose(); mat.dispose(); },
  };
}
