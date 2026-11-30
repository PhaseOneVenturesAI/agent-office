// Shared office furniture and canvas labels for HQ, Studio and Pitch.
import * as THREE from 'three';
import { PALETTE } from './materials';
import { mesh, roundedBox, toon } from '../toon';

const INK = '#2b2d42';
const CREAM = '#fffaf3';

/** Every geometry made here, which display cleanup leaves alone. */
const SHARED_GEOMETRY = new Set<THREE.BufferGeometry>();
const made = new Map<string, THREE.BufferGeometry>();
/** Shared geometry, made the first time it's wanted. */
function geo(key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
  let g = made.get(key);
  if (!g) {
    made.set(key, (g = make()));
    SHARED_GEOMETRY.add(g);
  }
  return g;
}

/** A simple writing desk: top and four legs, `w` by `d`, in the office's desk wood. */
export function simpleDesk(w: number, d: number, h = 0.78): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(geo(`top${w}x${d}`, () => roundedBox(w, 0.08, d, 0.06)), toon(PALETTE.desk), 0, h - 0.04, 0));
  const legs = toon('#8d99ae');
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) g.add(mesh(geo(`leg${h}`, () => new THREE.CylinderGeometry(0.035, 0.035, h - 0.08, 8)), legs, sx * (w / 2 - 0.1), (h - 0.08) / 2, sz * (d / 2 - 0.1)));
  return g;
}

/** A little canvas face whose words are redrawn only when they change. */
export class Face {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private canvas = document.createElement('canvas');
  private tex: THREE.CanvasTexture;
  private key = '';

  constructor(
    w: number,
    h: number,
    private px = 256,
  ) {
    this.canvas.width = px;
    this.canvas.height = Math.round((px * h) / w);
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: this.tex }));
  }

  /** Draws `paint` once per distinct `key`. */
  draw(key: string, paint: (c: CanvasRenderingContext2D, w: number, h: number) => void) {
    if (key === this.key) return;
    this.key = key;
    const c = this.canvas.getContext('2d')!;
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    paint(c, this.canvas.width, this.canvas.height);
    this.tex.needsUpdate = true;
  }

  dispose() {
    this.tex.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

export const FONT = (size: number, weight = 800) => `${weight} ${size}px Nunito, ui-rounded, system-ui, sans-serif`;

/** Text in a box, cut with an ellipsis to fit `maxW`. */
export function fitText(c: CanvasRenderingContext2D, text: string, x: number, y: number, maxW: number) {
  let t = text;
  while (t.length > 1 && c.measureText(t).width > maxW) t = t.slice(0, -2) + '…';
  c.fillText(t, x, y);
}

/** The factory machine: a cabinet with a progress window and a clock face showing its deadline. Front is +z. */
export function factoryMachine(): { group: THREE.Group; face: Face } {
  const group = new THREE.Group();
  group.add(mesh(geo('fact', () => roundedBox(0.7, 1.15, 0.6, 0.08)), toon('#8d99ae'), 0, 0.575, 0));
  group.add(mesh(geo('factTop', () => roundedBox(0.76, 0.08, 0.66, 0.05)), toon(INK), 0, 1.19, 0));
  const face = new Face(0.56, 0.5, 192);
  face.mesh.position.set(0, 0.78, 0.31);
  group.add(face.mesh);
  // A small chimney above the display.
  group.add(mesh(geo('chim', () => new THREE.CylinderGeometry(0.06, 0.07, 0.3, 8)), toon(INK), 0.22, 1.36, -0.12));
  return { group, face };
}

/** Frees a display's own geometry and materials, leaving the shared ones. */
export function disposeTree(root: THREE.Object3D) {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh && !(o as THREE.Sprite).isSprite) return;
    // Every sprite shares three.js's one quad, so only a mesh's geometry is its own to free.
    if (m.isMesh && m.geometry && !SHARED_GEOMETRY.has(m.geometry)) m.geometry.dispose();
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (const mat of mats) {
      if (!mat || mat.userData.shared) continue;
      // The toon cache's materials are everyone's; canvas labels own their materials.
      const map = (mat as THREE.MeshBasicMaterial).map;
      if (map instanceof THREE.CanvasTexture) {
        map.dispose();
        mat.dispose();
      }
    }
  });
}

export { CREAM, INK };
