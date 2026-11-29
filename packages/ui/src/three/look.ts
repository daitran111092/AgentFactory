import * as THREE from 'three';

/** Hologram palette and post settings (spec #9, from docs/mockups/rocket3d/hologram.html). */
export const CYAN = '#5eead4';
/** Threshold well above the mockup's 0.18 so textured rockets / arms / tower do not wash out: tuned by eye (Task 8: 0.7 → 0.85). */
export const BLOOM = { strength: 0.7, radius: 0.4, threshold: 0.85 };
export const LIGHTS = { sky: '#a5f3fc', ground: '#0f1420', hemi: 0.9, key: 1.6, rim: CYAN, rimI: 1.4 };

/** Self-lit emissive levels (hero polish 7): everything reads hazy and lit like the robot arm reference, moderately; the
 *  item on the pad (the part being welded / polished / reviewed / fixed / just done) clearly the brightest. Tuned by eye. */
export const EMISSIVE = { rocket: 0.3, item: 0.6, pad: 0.15, arm: 0.1 } as const;

type Lit = THREE.Material & { emissive?: THREE.Color; emissiveMap?: THREE.Texture | null; emissiveIntensity?: number; map?: THREE.Texture | null; color?: THREE.Color };
/** Make an owned material glow from its own look: emissive white × its map, or its colour when it has none. Materials
 *  without an emissive channel are left as they are. Returns `m` — never call this on a shared template material. */
export function selfLit<T extends THREE.Material>(m: T, intensity: number): T {
  const l = m as Lit;
  if (!l.emissive) return m;
  if (l.map) { l.emissive.set('#ffffff'); l.emissiveMap = l.map; } else if (l.color) l.emissive.copy(l.color);
  l.emissiveIntensity = intensity;
  return m;
}

/** Radial-gradient backdrop (#1b2333 → #0f1420), centred on the area right of the chat. */
export function makeBackdrop(frac: number): THREE.CanvasTexture {
  const c = document.createElement('canvas'); c.width = 512; c.height = 256;
  const g = c.getContext('2d');
  if (g) {
    const cx = c.width * (frac + (1 - frac) / 2), cy = c.height * 0.45;
    const grad = g.createRadialGradient(cx, cy, 0, cx, cy, c.width * 0.7);
    grad.addColorStop(0, '#1b2333'); grad.addColorStop(1, '#0f1420');
    g.fillStyle = grad; g.fillRect(0, 0, c.width, c.height);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
