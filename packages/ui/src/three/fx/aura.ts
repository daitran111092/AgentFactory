// Aura (spec decision 11, hero polish 2): an additive shell on finished parts — a warm golden halo (ref-arm-glow): a wide,
// soft fresnel a little off the surface, a slow breath and a few glints, bright enough at the rim that bloom haloes it.
// `strength`: 0 off, 1 a subtle breathing glow, up to 3 the done-flash.
import * as THREE from 'three';

/** Halo colour (warm gold, between #ffd28a and #ffb35c) and shell offset (model units along the normal). */
export const AURA = { color: '#ffc477', offset: 0.012 } as const;

export function auraMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { t: { value: 0 }, strength: { value: 0 }, color: { value: new THREE.Color(AURA.color) } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.FrontSide,
    vertexShader: `varying vec3 vN, vV, vW; void main(){ vec4 w = modelMatrix * vec4(position + normal * ${AURA.offset}, 1.);
      vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal); vV = normalize(cameraPosition - w.xyz); gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `uniform float t, strength; uniform vec3 color; varying vec3 vN, vV, vW;
      float h(vec3 p){ return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
      void main(){
        float fres = pow(max(0., 1. - abs(dot(normalize(vN), normalize(vV)))), 1.3);
        float breath = .55 + .45 * sin(t * 1.6 + vW.y * 3.);
        float glint = step(.997, h(floor(vW * 90.) + floor(t * 6.))) * .9;
        float a = strength * (fres * (.6 + .3 * breath) + .07 + glint * .5);
        gl_FragColor = vec4(color * a, a); }`,
  });
}
