import * as THREE from 'three';

/**
 * Cyan floor: a fine grid under the engineer and the arc, fading to the edge.
 */
export function makeFloor() {
  const geo = new THREE.CircleGeometry(1, 96);
  const mat = new THREE.ShaderMaterial({
    uniforms: { t: { value: 0 }, uRadius: { value: 4 } }, transparent: true, depthWrite: false,
    vertexShader: `uniform float uRadius; varying vec2 vP; void main(){ vP = position.xy * uRadius; gl_Position = projectionMatrix * modelViewMatrix * vec4(position.xy * uRadius, position.z, 1.); }`,
    fragmentShader: `varying vec2 vP; uniform float uRadius;
      void main(){ float r = length(vP); vec2 g = abs(fract(vP*2.) - .5); float line = 1. - smoothstep(0., .03, min(g.x, g.y));
        gl_FragColor = vec4(vec3(.37,.92,.83), line*.07 * smoothstep(uRadius, uRadius*.2, r)); }`,
  });
  const mesh = new THREE.Mesh(geo, mat); mesh.rotation.x = -Math.PI / 2; mesh.position.y = -0.005;
  return {
    mesh,
    setRadius(r: number) { mat.uniforms.uRadius.value = r; },
    update(dt: number, still: boolean) { if (!still) mat.uniforms.t.value += dt; },
    dispose() { geo.dispose(); mat.dispose(); },
  };
}
