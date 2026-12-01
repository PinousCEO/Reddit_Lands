import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

/**
 * Accumulates many small primitive parts into one vertex-colored geometry.
 * Every model in the game (buildings, props, trees) is assembled this way so
 * that a whole asset is a single draw call and shares one stylized material.
 *
 * uv.y is repurposed as "sway weight" for the wind shader (0 = rigid).
 */

const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _c = new THREE.Color();
const _nm = new THREE.Matrix3();

export type PartOpts = {
  /** Vertical brightness gradient across the part: [bottom, top] multipliers. */
  shade?: [number, number];
  /** Wind sway weight for the whole part, or a function of world-space y. */
  sway?: number | ((y: number) => number);
  /** Replace normals with directions from this point (puffy foliage). */
  puff?: { center: THREE.Vector3; amount: number };
};

/** Shared by body and glow when baking a generated design on a server worker. */
export type VertexBudget = { remaining: number };

export class GeoBuilder {
  constructor(private readonly budget?: VertexBudget) {}

  private pos: number[] = [];
  private nor: number[] = [];
  private col: number[] = [];
  private uv: number[] = [];

  get vertexCount(): number {
    return this.pos.length / 3;
  }

  add(geometry: THREE.BufferGeometry, color: THREE.ColorRepresentation, matrix?: THREE.Matrix4, opts: PartOpts = {}): this {
    if (this.budget) {
      this.budget.remaining -= geometry.index?.count ?? geometry.getAttribute('position').count;
      if (this.budget.remaining < 0) {
        geometry.dispose();
        throw new Error('Model exceeds the visual review geometry limit.');
      }
    }
    const geo = geometry.index ? geometry.toNonIndexed() : geometry;
    const p = geo.getAttribute('position');
    const n = geo.getAttribute('normal');
    if (matrix) _nm.getNormalMatrix(matrix);
    _c.set(color);
    const start = this.pos.length;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < p.count; i++) {
      _v.fromBufferAttribute(p, i);
      if (matrix) _v.applyMatrix4(matrix);
      this.pos.push(_v.x, _v.y, _v.z);
      minY = Math.min(minY, _v.y);
      maxY = Math.max(maxY, _v.y);
      if (opts.puff) {
        const gx = n.getX(i);
        const gy = n.getY(i);
        const gz = n.getZ(i);
        _n.set(gx, gy, gz);
        if (matrix) _n.applyMatrix3(_nm).normalize();
        const out = _v.clone().sub(opts.puff.center).normalize();
        _n.lerp(out, opts.puff.amount).normalize();
      } else {
        _n.fromBufferAttribute(n, i);
        if (matrix) _n.applyMatrix3(_nm).normalize();
      }
      this.nor.push(_n.x, _n.y, _n.z);
    }
    const span = Math.max(1e-5, maxY - minY);
    const [s0, s1] = opts.shade ?? [1, 1];
    for (let i = start; i < this.pos.length; i += 3) {
      const y = this.pos[i + 1];
      const k = s0 + (s1 - s0) * ((y - minY) / span);
      this.col.push(_c.r * k, _c.g * k, _c.b * k);
      const sway = typeof opts.sway === 'function' ? opts.sway(y) : (opts.sway ?? 0);
      this.uv.push(0, sway);
    }
    if (geo !== geometry) geo.dispose();
    geometry.dispose();
    return this;
  }

  /** Small low-frequency wobble so nothing is perfectly straight (hand-made feel). */
  wobble(amount: number, frequency = 2.1, seed = 0): this {
    for (let i = 0; i < this.pos.length; i += 3) {
      const x = this.pos[i];
      const y = this.pos[i + 1];
      const z = this.pos[i + 2];
      this.pos[i] += Math.sin(y * frequency * 1.7 + z * frequency + seed) * amount;
      this.pos[i + 1] += Math.sin(x * frequency * 1.3 + z * frequency * 0.9 + seed * 2.1) * amount * 0.6;
      this.pos[i + 2] += Math.sin(x * frequency + y * frequency * 1.9 + seed * 1.3) * amount;
    }
    return this;
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();

/** Compose a transform: translate, then rotate (XYZ euler), then scale. */
export const xf = (
  x = 0,
  y = 0,
  z = 0,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = sx,
  sz = sx
): THREE.Matrix4 => {
  _q.setFromEuler(_e.set(rx, ry, rz, 'YXZ'));
  return new THREE.Matrix4().compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
};

export const mul = (a: THREE.Matrix4, b: THREE.Matrix4): THREE.Matrix4 => new THREE.Matrix4().multiplyMatrices(a, b);

export const rbox = (w: number, h: number, d: number, r = 0.04, seg = 2): THREE.BufferGeometry =>
  new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2 - 1e-3, h / 2 - 1e-3, d / 2 - 1e-3));

export const cyl = (rTop: number, rBot: number, h: number, seg = 16, open = false): THREE.BufferGeometry =>
  new THREE.CylinderGeometry(rTop, rBot, h, seg, 1, open);

export const ball = (r: number, detail = 1): THREE.BufferGeometry => new THREE.IcosahedronGeometry(r, detail);

/** Lumpy sphere for foliage and rocks. Deterministic for a given seed. */
export const blob = (r: number, detail: number, lump: number, seed: number): THREE.BufferGeometry => {
  const g = new THREE.IcosahedronGeometry(r, detail);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    _v.fromBufferAttribute(p, i);
    const d = _v.clone().normalize();
    const k =
      1 +
      lump *
        (Math.sin(d.x * 3.1 + seed) * Math.sin(d.y * 2.7 + seed * 1.7) * 0.6 +
          Math.sin(d.z * 4.3 + seed * 0.6 + d.x * 2.0) * 0.4);
    _v.multiplyScalar(k);
    p.setXYZ(i, _v.x, _v.y, _v.z);
  }
  g.computeVertexNormals();
  return g;
};

export const shadeHex = (hex: THREE.ColorRepresentation, mulV: number, shiftHue = 0): THREE.Color => {
  const c = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  c.setHSL((hsl.h + shiftHue + 1) % 1, hsl.s, Math.min(1, hsl.l * mulV));
  return c;
};
