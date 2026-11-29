// Hologram material — ported from hologram.html (holoMaterial) and arm.html (holoMat `cut`).
import * as THREE from 'three';

const VERT = `
  uniform float t, uGlitch; varying vec3 vW, vN, vV; varying vec2 vUv;
  float h(float n){ return fract(sin(n)*43758.5453); }
  void main(){
    vUv = uv; vec4 w = modelMatrix * vec4(position, 1.);
    float burst = step(.92, h(floor(t*3.)));
    float slice = step(.75, h(floor(w.y*28.) + floor(t*24.)));
    w.x += uGlitch * burst * slice * (h(floor(t*24.)) - .5) * .06;
    vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal); vV = normalize(cameraPosition - w.xyz);
    gl_Position = projectionMatrix * viewMatrix * w; }`;
const FRAG = `
  uniform float t, reveal, cut, scanY, uFresnel, uGrid, uScan, uTint; uniform vec3 cyan, bandCol; uniform sampler2D map; uniform float hasMap;
  varying vec3 vW, vN, vV; varying vec2 vUv;
  void main(){
    if (vW.y > reveal || vW.y < cut) discard;
    float fres = pow(max(0., 1. - abs(dot(normalize(vN), normalize(vV)))), 2.2);
    float ang = atan(vW.z, vW.x) / 6.2831853;
    float gy = 1. - smoothstep(0., fwidth(vW.y*70.)*1.5, .5 - abs(fract(vW.y*70.) - .5));
    float gx = 1. - smoothstep(0., fwidth(ang*90.)*1.5, .5 - abs(fract(ang*90.) - .5));
    float grid = max(gx, gy);
    float scan = pow(.5 + .5*sin((vW.y - t*.18)*260.), 18.) * .7 + smoothstep(.06, 0., abs(fract(vW.y*1.2 - t*.25) - .5)) * .35;
    float e = (reveal - vW.y) / .012; float edge = exp(-e*e);
    vec3 tex = hasMap > .5 ? texture2D(map, vUv).rgb : cyan;
    vec3 base = mix(cyan, mix(cyan, tex * 1.3, .45), uTint);
    float a = .05 + uFresnel * fres * .9 + uGrid * grid * .22 + uScan * scan * .3;
    float s = (vW.y - scanY) / .015; float band = exp(-s*s);       // x-ray review: the pale-teal line the beams sweep
    vec3 col = base * a + vec3(.85, 1., .97) * edge * .55 + bandCol * band * .8;
    gl_FragColor = vec4(col, clamp(a + edge * .5 + band * .6, 0., 1.)); }`;

/** reveal: world-y projected up to (default: everything shown); cut: world-y below which is discarded; scanY: world-y of a pale-teal scan band (default: none). */
export function hologramMaterial(map: THREE.Texture | null): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      t: { value: 0 }, reveal: { value: 1000 }, cut: { value: -10 }, scanY: { value: -1000 }, cyan: { value: new THREE.Color('#5eead4') }, bandCol: { value: new THREE.Color('#8ef5e2') },
      map: { value: map }, hasMap: { value: map ? 1 : 0 },
      uFresnel: { value: 1 }, uGrid: { value: 1 }, uScan: { value: 1 }, uGlitch: { value: 1 }, uTint: { value: 1 },
    },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.FrontSide,
    vertexShader: VERT, fragmentShader: FRAG,
  });
}
