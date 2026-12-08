import * as THREE from 'three';
import { addDressings } from './dressingKit';
import type { Blueprint, BlueprintVolume, ColorKey, Side } from '../../../shared/assets/blueprint';
import { GeoBuilder, ball, cyl, mul, rbox, shadeHex, xf, type VertexBudget } from './builder';
import { addParts } from './recipeKit';

/**
 * Procedural building kit: Blueprint -> geometry.
 * Local space: origin at footprint center on the ground, +x east, +z south
 * (side 's' is the default front), 1 unit = 1 tile.
 */

export type KitModel = {
  fitScale?: number;
  body: THREE.BufferGeometry;
  /** Emissive parts (window panes, lanterns). */
  glow: THREE.BufferGeometry | null;
  height: number;
  /** Chimney tops in model space (smoke comes out here). */
  smoke?: THREE.Vector3[];
  /** Water spouts in model space (droplets leap from here). */
  spray?: THREE.Vector3[];
};

const GLASS = '#ffe6b0';
const WALL_SHADE: [number, number] = [0.86, 1.04];

type Ctx = {
  b: GeoBuilder;
  g: GeoBuilder;
  col: (k: ColorKey) => string;
  /** Volume origin transform (translation to pos + elevation). */
  M: THREE.Matrix4;
  v: BlueprintVolume;
  seed: number;
  smoke: THREE.Vector3[];
};

const SIDE_ROT: Record<Side, number> = { s: 0, e: Math.PI / 2, n: Math.PI, w: -Math.PI / 2 };

/** Half-extent of the wall along the outward axis of a side, at height y. */
const wallOffset = (v: BlueprintVolume, side: Side, y: number): number => {
  const k = 1 - (v.taper ?? 0) * Math.min(1, Math.max(0, y / v.height));
  if (v.shape === 'round') return (v.size[0] / 2) * k;
  return ((side === 's' || side === 'n' ? v.size[1] : v.size[0]) / 2) * k;
};

const wallWidth = (v: BlueprintVolume, side: Side, y: number): number => {
  const k = 1 - (v.taper ?? 0) * Math.min(1, Math.max(0, y / v.height));
  if (v.shape === 'round') return v.size[0] * 0.62 * k;
  return (side === 's' || side === 'n' ? v.size[0] : v.size[1]) * k;
};

/** Frame on a wall: local +z points outward, origin on the wall surface at (x along wall, y up). */
const onWall = (c: Ctx, side: Side, x: number, y: number, out = 0): THREE.Matrix4 => {
  const rot = SIDE_ROT[side];
  let off = wallOffset(c.v, side, y);
  if (c.v.shape === 'round') {
    // Follow the curve: push decorations placed off-center back onto the cylinder.
    off = Math.sqrt(Math.max(0.0001, off * off - x * x));
  }
  return mul(c.M, mul(xf(0, 0, 0, 0, rot, 0), xf(x, y, off + out)));
};

const archShape = (w: number, h: number): THREE.Shape => {
  const s = new THREE.Shape();
  const r = w / 2;
  s.moveTo(-r, 0);
  s.lineTo(-r, h - r);
  s.absarc(0, h - r, r, Math.PI, 0, true);
  s.lineTo(r, 0);
  s.closePath();
  return s;
};

const extrude = (shape: THREE.Shape, depth: number): THREE.BufferGeometry =>
  new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.008, bevelSegments: 1, curveSegments: 8 });

const addDoor = (c: Ctx): void => {
  const door = c.v.door;
  if (!door) return;
  const scale = Math.min(1, wallWidth(c.v, door.side, 0.3) / 0.62);
  const w = 0.34 * scale;
  const h = 0.6 * Math.min(1, c.v.height / 0.8);
  const F = onWall(c, door.side, 0, 0.1);
  if (door.style === 'arched') {
    c.b.add(extrude(archShape(w + 0.1, h + 0.05), 0.05), c.col('trim'), mul(F, xf(0, 0, -0.02)));
    c.b.add(extrude(archShape(w, h), 0.05), c.col(door.color), mul(F, xf(0, 0, 0.0)), { shade: [0.85, 1.05] });
  } else {
    c.b.add(rbox(w + 0.1, h + 0.05, 0.06, 0.02), c.col('trim'), mul(F, xf(0, (h + 0.05) / 2, 0.005)));
    c.b.add(rbox(w, h, 0.05, 0.015), c.col(door.color), mul(F, xf(0, h / 2, 0.035)), { shade: [0.85, 1.05] });
    // Glass upper panel.
    c.g.add(rbox(w * 0.6, h * 0.36, 0.02, 0.008), GLASS, mul(F, xf(0, h * 0.68, 0.058)));
  }
  c.b.add(ball(0.022, 1), '#f3d38a', mul(F, xf(w * 0.3, h * 0.45, 0.065)));
  // Doorstep.
  c.b.add(rbox(w + 0.22, 0.07, 0.2, 0.025), c.col('stone'), mul(F, xf(0, -0.07, 0.08)), { shade: [0.9, 1.05] });
};

const addWindow = (c: Ctx, side: Side, x: number, y: number, s: number, withBox: boolean, shutters: boolean): void => {
  const w = 0.24 * s;
  const h = 0.3 * s;
  const F = onWall(c, side, x, y);
  c.b.add(rbox(w + 0.07, h + 0.07, 0.05, 0.02), c.col('trim'), mul(F, xf(0, 0, 0.005)));
  c.g.add(rbox(w, h, 0.02, 0.008), GLASS, mul(F, xf(0, 0, 0.026)));
  c.b.add(rbox(0.018, h, 0.016, 0.004), c.col('trim'), mul(F, xf(0, 0, 0.036)));
  c.b.add(rbox(w, 0.018, 0.016, 0.004), c.col('trim'), mul(F, xf(0, 0.01, 0.036)));
  c.b.add(rbox(w + 0.12, 0.035, 0.09, 0.012), c.col('trim'), mul(F, xf(0, -h / 2 - 0.045, 0.035)));
  if (shutters) {
    for (const sx of [-1, 1]) {
      c.b.add(rbox(0.085 * s, h + 0.03, 0.025, 0.008), c.col('accent'), mul(F, xf(sx * (w / 2 + 0.085 * s), 0, 0.012, 0, sx * -0.12, 0)), {
        shade: [0.88, 1.04],
      });
    }
  }
  if (withBox) {
    const by = -h / 2 - 0.1;
    c.b.add(rbox(w + 0.1, 0.07, 0.1, 0.02), c.col('wood'), mul(F, xf(0, by, 0.07)));
    const blooms = ['#f6a5b6', '#fff3d0', '#f7c873', '#c9a3e0'];
    for (let i = 0; i < 5; i++) {
      const fx = (i / 4 - 0.5) * (w + 0.02);
      c.b.add(ball(0.04, 1), '#7fb56b', mul(F, xf(fx, by + 0.05, 0.07)), { shade: [0.8, 1.1] });
      c.b.add(ball(0.026, 1), blooms[(i + c.seed) % blooms.length], mul(F, xf(fx + 0.012, by + 0.09, 0.085 + (i % 2) * 0.015)));
    }
  }
};

const addWindows = (c: Ctx): void => {
  const win = c.v.windows;
  if (!win) return;
  for (const side of win.sides) {
    for (let row = 0; row < win.rows; row++) {
      const y = c.v.height * ((row + 0.5) / win.rows) * (win.rows === 1 ? 1.12 : 1.0) + (win.rows === 1 ? 0 : 0.06);
      const width = wallWidth(c.v, side, y);
      const hasDoor = c.v.door?.side === side && row === 0;
      const hasAwning = c.v.awning?.side === side && row === 0;
      const s = Math.min(1, Math.max(0.55, (c.v.height / win.rows) / 0.95), width / 0.5);
      let xs: number[] = [];
      if (hasDoor) {
        if (width > 1.15) xs = [-width * 0.31, width * 0.31];
      } else {
        const n = Math.max(1, Math.min(win.perRow, Math.floor(width / 0.48)));
        for (let i = 0; i < n; i++) xs.push(((i + 0.5) / n - 0.5) * width * 0.86);
      }
      for (const x of xs) addWindow(c, side, x, y, s, win.flowerBox === true && !hasAwning, win.shutters === true && width / Math.max(1, xs.length) > 0.6);
    }
  }
};

const addAwning = (c: Ctx): void => {
  const a = c.v.awning;
  if (!a) return;
  const width = wallWidth(c.v, a.side, 0.8) * 0.92;
  const y = Math.min(c.v.height * 0.8, 0.86);
  const n = Math.max(4, Math.round(width / 0.17));
  const sw = width / n;
  for (let i = 0; i < n; i++) {
    const x = (i + 0.5 - n / 2) * sw;
    const color = c.col(i % 2 === 0 ? a.colorA : a.colorB);
    const F = onWall(c, a.side, x, y);
    c.b.add(rbox(sw * 1.02, 0.03, 0.46, 0.012), color, mul(F, xf(0, -0.085, 0.2, 0.42, 0, 0)), { shade: [0.9, 1.06] });
    // Scalloped valance.
    c.b.add(cyl(sw * 0.5, sw * 0.5, 0.03, 10), color, mul(F, xf(0, -0.2, 0.405, Math.PI / 2, 0, 0)), { shade: [0.84, 1.0] });
  }
  for (const sx of [-1, 1]) {
    const F = onWall(c, a.side, sx * (width / 2 - 0.02), y);
    c.b.add(cyl(0.012, 0.012, 0.5, 6), c.col('wood'), mul(F, xf(0, -0.13, 0.2, 0.42 + Math.PI / 2, 0, 0)));
  }
};

const addSign = (c: Ctx): void => {
  const sg = c.v.sign;
  if (!sg) return;
  const y = Math.min(c.v.height - 0.02, c.v.awning?.side === sg.side ? c.v.height * 0.8 + 0.2 : c.v.height * 0.84);
  const F = onWall(c, sg.side, 0, y);
  c.b.add(rbox(0.56, 0.2, 0.05, 0.03), c.col('trim'), mul(F, xf(0, 0, 0.03)));
  c.b.add(rbox(0.5, 0.14, 0.05, 0.03), c.col(sg.color), mul(F, xf(0, 0, 0.042)), { shade: [0.9, 1.05] });
  for (let i = 0; i < 3; i++) c.b.add(ball(0.03, 1), c.col('trim'), mul(F, xf((i - 1) * 0.13, 0, 0.066, 0, 0, 0, 1, 1, 0.5)));
};

/** Layered shingle gable. Local frame: ridge along x, eaves at +-z. */
const gableRoof = (c: Ctx, R: THREE.Matrix4, w: number, d: number, y0: number): void => {
  const { roof } = c.v;
  const ov = roof.overhang;
  const span = d / 2 + ov;
  const rise = roof.height;
  const len = Math.hypot(span, rise);
  const ang = Math.atan2(rise, span);
  const rows = Math.max(3, Math.round(len / 0.21));
  const rowW = len / rows;
  const c1 = c.col(roof.color);
  const c2 = shadeHex(c1, 0.9, 0.012);
  for (const sgn of [1, -1]) {
    for (let i = 0; i < rows; i++) {
      const u = (i + 0.5) / rows;
      const z = sgn * span * (1 - u);
      const y = y0 + rise * u + 0.035;
      const jitter = ((i * 7 + (sgn > 0 ? 3 : 0) + c.seed) % 5) * 0.012;
      c.b.add(
        rbox(w + ov * 2 + jitter, 0.055, rowW * 1.42, 0.022),
        i % 2 === 0 ? c1 : c2,
        mul(R, xf(0, y, z, sgn * (ang - 0.07), 0, 0)),
        { shade: [0.9, 1.06] }
      );
    }
  }
  // Ridge cap.
  c.b.add(cyl(0.05, 0.05, w + ov * 2 + 0.08, 8), shadeHex(c1, 0.82), mul(R, xf(0, y0 + rise + 0.045, 0, 0, 0, Math.PI / 2)));
  // Gable end walls (triangles), flush with the walls below.
  const wallCol = new THREE.Color(c.col(c.v.wall));
  const hx = w / 2 - 0.002;
  const peak = rise * ((d / 2) / span);
  const tri = new THREE.BufferGeometry();
  const P: number[] = [];
  const N: number[] = [];
  for (const sx of [1, -1]) {
    const a = [sx * hx, y0 - 0.02, -d / 2 + 0.02];
    const b2 = [sx * hx, y0 - 0.02, d / 2 - 0.02];
    const t = [sx * hx, y0 + peak, 0];
    const order = sx > 0 ? [b2, a, t] : [a, b2, t];
    for (const p of order) {
      P.push(p[0], p[1], p[2]);
      N.push(sx, 0, 0);
    }
  }
  tri.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  tri.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  c.b.add(tri, wallCol, R, { shade: [1.0, 1.06] });
  if (c.v.timber) {
    for (const sx of [1, -1]) {
      c.b.add(rbox(0.05, peak * 0.95, 0.06, 0.012), c.col('wood'), mul(R, xf(sx * (hx + 0.012), y0 + peak * 0.46, 0)));
      c.b.add(rbox(0.05, 0.06, d * 0.5, 0.012), c.col('wood'), mul(R, xf(sx * (hx + 0.012), y0 + peak * 0.42, 0)));
    }
  }
};

const flat4 = (rTop: number, rBot: number, h: number): THREE.BufferGeometry => {
  const g = new THREE.CylinderGeometry(rTop * Math.SQRT2, rBot * Math.SQRT2, h, 4, 1).toNonIndexed();
  g.rotateY(Math.PI / 4);
  g.computeVertexNormals();
  return g;
};

const hipRoof = (c: Ctx, w: number, d: number, y0: number): void => {
  const { roof } = c.v;
  const hw = w / 2 + roof.overhang;
  const hd = d / 2 + roof.overhang;
  const tiers = 3;
  const c1 = c.col(roof.color);
  const c2 = shadeHex(c1, 0.9, 0.012);
  for (let i = 0; i < tiers; i++) {
    const u0 = i / tiers;
    const u1 = (i + 1) / tiers;
    const rb = 1 - u0 * 0.9 + (i > 0 ? 0.07 : 0);
    const rt = 1 - u1 * 0.9;
    const th = roof.height / tiers;
    c.b.add(flat4(rt, rb, th + 0.03), i % 2 === 0 ? c1 : c2, mul(c.M, xf(0, y0 + th * (i + 0.5) + 0.03, 0, 0, 0, 0, hw, 1, hd)), {
      shade: [0.9, 1.06],
    });
  }
  c.b.add(rbox(hw * 2 + 0.04, 0.06, hd * 2 + 0.04, 0.025), shadeHex(c1, 0.84), mul(c.M, xf(0, y0 + 0.02, 0)));
  c.b.add(ball(0.06, 1), c.col('trim'), mul(c.M, xf(0, y0 + roof.height + 0.06, 0)));
};

const coneRoof = (c: Ctx, r: number, y0: number): void => {
  const { roof } = c.v;
  const R = r + roof.overhang;
  const tiers = Math.max(3, Math.round(roof.height / 0.24));
  const c1 = c.col(roof.color);
  const c2 = shadeHex(c1, 0.9, 0.012);
  const prof = (u: number): number => R * Math.pow(1 - u, 1.25);
  for (let i = 0; i < tiers; i++) {
    const u0 = i / tiers;
    const u1 = (i + 1) / tiers;
    const th = roof.height / tiers;
    c.b.add(cyl(Math.max(0.012, prof(u1)), prof(u0) + (i > 0 ? R * 0.07 : 0), th + 0.025, 20), i % 2 === 0 ? c1 : c2, mul(c.M, xf(0, y0 + th * (i + 0.5) + 0.02, 0)), {
      shade: [0.9, 1.06],
    });
  }
  c.b.add(cyl(R + 0.015, R + 0.015, 0.05, 20), shadeHex(c1, 0.84), mul(c.M, xf(0, y0 + 0.012, 0)));
  c.b.add(ball(0.045, 1), c.col('trim'), mul(c.M, xf(0, y0 + roof.height + 0.05, 0)));
  c.b.add(cyl(0.006, 0.014, 0.16, 6), c.col('trim'), mul(c.M, xf(0, y0 + roof.height + 0.15, 0)));
};

const domeRoof = (c: Ctx, rx: number, rz: number, y0: number): void => {
  const { roof } = c.v;
  const g = new THREE.SphereGeometry(1, 24, 10, 0, Math.PI * 2, 0, Math.PI / 2);
  c.b.add(g, c.col(roof.color), mul(c.M, xf(0, y0, 0, 0, 0, 0, rx + roof.overhang * 0.5, roof.height, rz + roof.overhang * 0.5)), {
    shade: [0.88, 1.08],
  });
  c.b.add(cyl(rx + roof.overhang * 0.5 + 0.03, rx + roof.overhang * 0.5 + 0.03, 0.06, 24), c.col('trim'), mul(c.M, xf(0, y0 + 0.01, 0, 0, 0, 0, 1, 1, rz / rx)));
  c.b.add(ball(0.055, 1), c.col('trim'), mul(c.M, xf(0, y0 + roof.height + 0.04, 0)));
};

const flatRoof = (c: Ctx, w: number, d: number, y0: number): void => {
  const { roof } = c.v;
  const ov = roof.overhang;
  c.b.add(rbox(w + ov * 2, 0.1, d + ov * 2, 0.04), c.col(roof.color), mul(c.M, xf(0, y0 + 0.05, 0)), { shade: [0.9, 1.05] });
  c.b.add(rbox(w + ov * 2 - 0.12, Math.max(0.06, roof.height * 0.3), d + ov * 2 - 0.12, 0.03), c.col('trim'), mul(c.M, xf(0, y0 + 0.12, 0)));
};

const addVolume = (c: Ctx): number => {
  const v = c.v;
  const [w, d] = v.size;
  const h = v.height;
  const taper = v.taper ?? 0;
  const grounded = (v.elevation ?? 0) < 0.05;
  const wall = c.col(v.wall);
  let roofY = h;
  let roofR = (w / 2) * (1 - taper);

  if (v.shape === 'round') {
    const r = w / 2;
    if (grounded) c.b.add(cyl(r + 0.05, r + 0.07, 0.16, 24), c.col('stone'), mul(c.M, xf(0, 0.06, 0)), { shade: [0.84, 1.04] });
    if (v.bands) {
      // Share the wall's edge rings so the final vertex wobble cannot bury a stripe.
      const radiusAt = (y: number) => r * (1 - taper * y / h);
      const shadeAt = (y: number) => WALL_SHADE[0] + (WALL_SHADE[1] - WALL_SHADE[0]) * y / h;
      const section = (lo: number, hi: number, color: string) => {
        c.b.add(cyl(radiusAt(hi), radiusAt(lo), hi - lo, 28, lo > 0 && hi < h), color,
          mul(c.M, xf(0, (lo + hi) / 2, 0)), { shade: [shadeAt(lo), shadeAt(hi)] });
      };
      const spacing = h / (v.bands.count + 1);
      const halfBand = Math.min(0.065 * h, spacing * 0.4);
      let bottom = 0;
      for (let i = 0; i < v.bands.count; i++) {
        const center = (i + 1) * spacing;
        section(bottom, center - halfBand, wall);
        section(center - halfBand, center + halfBand, c.col(v.bands.color));
        bottom = center + halfBand;
      }
      section(bottom, h, wall);
    } else {
      c.b.add(cyl(r * (1 - taper), r, h, 28), wall, mul(c.M, xf(0, h / 2, 0)), { shade: WALL_SHADE });
    }
    if (v.lantern) {
      const rt = r * (1 - taper);
      c.b.add(cyl(rt + 0.16, rt + 0.1, 0.07, 24), c.col('trim'), mul(c.M, xf(0, h + 0.035, 0)));
      const rail = new THREE.TorusGeometry(rt + 0.14, 0.012, 6, 24);
      c.b.add(rail, c.col('wood'), mul(c.M, xf(0, h + 0.2, 0, Math.PI / 2, 0, 0)));
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        c.b.add(cyl(0.01, 0.01, 0.14, 5), c.col('wood'), mul(c.M, xf(Math.cos(a) * (rt + 0.14), h + 0.13, Math.sin(a) * (rt + 0.14))));
      }
      c.g.add(cyl(rt * 0.78, rt * 0.78, 0.36, 16), '#fff0c0', mul(c.M, xf(0, h + 0.25, 0)));
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        c.b.add(cyl(0.014, 0.014, 0.36, 5), c.col('trim'), mul(c.M, xf(Math.cos(a) * rt * 0.8, h + 0.25, Math.sin(a) * rt * 0.8)));
      }
      roofY = h + 0.43;
      roofR = rt * 0.9;
    }
  } else {
    if (grounded) c.b.add(rbox(w + 0.09, 0.18, d + 0.09, 0.05), c.col('stone'), mul(c.M, xf(0, 0.06, 0)), { shade: [0.84, 1.04] });
    const g = rbox(w, h, d, 0.05, 3);
    if (taper > 0) {
      const p = g.getAttribute('position');
      for (let i = 0; i < p.count; i++) {
        const k = 1 - taper * ((p.getY(i) + h / 2) / h);
        p.setX(i, p.getX(i) * k);
        p.setZ(i, p.getZ(i) * k);
      }
    }
    c.b.add(g, wall, mul(c.M, xf(0, h / 2, 0)), { shade: WALL_SHADE });
    if (v.timber) {
      for (const sx of [-1, 1])
        for (const sz of [-1, 1])
          c.b.add(rbox(0.07, h, 0.07, 0.015), c.col('wood'), mul(c.M, xf(sx * (w / 2 - 0.02), h / 2, sz * (d / 2 - 0.02))), { shade: [0.86, 1.04] });
      c.b.add(rbox(w + 0.03, 0.06, d + 0.03, 0.015), c.col('wood'), mul(c.M, xf(0, h - 0.04, 0)));
    }
  }

  const tw = w * (1 - taper);
  const td = d * (1 - taper);
  switch (v.roof.type) {
    case 'gable':
      if (v.roof.ridge === 'z') gableRoof(c, mul(c.M, xf(0, 0, 0, 0, Math.PI / 2, 0)), td, tw, roofY);
      else gableRoof(c, c.M, tw, td, roofY);
      break;
    case 'hip':
      hipRoof(c, tw, td, roofY);
      break;
    case 'cone':
      coneRoof(c, v.shape === 'round' ? roofR : Math.max(tw, td) * 0.62, roofY);
      break;
    case 'dome':
      domeRoof(c, v.shape === 'round' ? roofR : tw / 2, v.shape === 'round' ? roofR : td / 2, roofY);
      break;
    case 'flat':
      flatRoof(c, tw, td, roofY);
      break;
  }

  if (v.chimney && (v.roof.type === 'gable' || v.roof.type === 'hip')) {
    const ch = v.roof.height * 0.95 + 0.18;
    const cx = v.roof.ridge === 'z' ? tw * 0.2 : tw * 0.26;
    const cz = v.roof.ridge === 'z' ? -td * 0.24 : -td * 0.2;
    c.b.add(rbox(0.2, ch, 0.2, 0.03), c.col('stone'), mul(c.M, xf(cx, roofY + ch / 2 + 0.05, cz)), { shade: [0.9, 1.05] });
    c.b.add(rbox(0.26, 0.06, 0.26, 0.02), shadeHex(c.col('stone'), 0.86), mul(c.M, xf(cx, roofY + ch + 0.06, cz)));
    c.b.add(cyl(0.05, 0.06, 0.08, 8), c.col('roof2'), mul(c.M, xf(cx, roofY + ch + 0.12, cz)));
    c.smoke.push(new THREE.Vector3(cx, roofY + ch + 0.2, cz).applyMatrix4(c.M));
  }

  addDoor(c);
  addWindows(c);
  addAwning(c);
  addSign(c);
  return (v.elevation ?? 0) + roofY + v.roof.height + 0.2;
};

export const buildBlueprintModel = (bp: Blueprint, seed = 0, budget?: VertexBudget): KitModel => {
  const b = new GeoBuilder(budget);
  const g = new GeoBuilder(budget);
  let height = 0;
  const smoke: THREE.Vector3[] = [];
  if (bp.site) {
    // The ground of an open-air place: a low slab over the whole lot with a few darker, wetter patches.
    const [fw, fd] = bp.footprint;
    b.add(rbox(fw - 0.08, 0.07, fd - 0.08, 0.03), bp.site.ground, xf(0, 0.035, 0), { shade: [0.94, 1.04] });
    const patches = Math.max(2, Math.round(fw * fd * 0.6));
    for (let i = 0; i < patches; i++) {
      const h1 = Math.abs(Math.sin((seed + 1) * 12.9898 + i * 78.233) * 43758.5453) % 1;
      const h2 = Math.abs(Math.sin((seed + 1) * 39.3468 + i * 11.135) * 24634.6345) % 1;
      const h3 = Math.abs(Math.sin((seed + 1) * 73.156 + i * 52.235) * 12414.3123) % 1;
      const r = 0.16 + h3 * 0.2;
      b.add(cyl(r, r, 0.012, 14), shadeHex(bp.site.ground, 0.8 + h3 * 0.12), xf((h1 - 0.5) * (fw - 0.7), 0.074, (h2 - 0.5) * (fd - 0.7)));
    }
    height = 0.1;
  }
  bp.volumes.forEach((v, i) => {
    const c: Ctx = {
      b,
      g,
      smoke,
      col: (k) => bp.palette[k],
      M: xf(v.pos[0], v.elevation ?? 0, v.pos[1]),
      v,
      seed: seed + i * 3,
    };
    height = Math.max(height, addVolume(c));
  });
  b.wobble(0.011, 2.3, seed);
  g.wobble(0.011, 2.3, seed);
  // Detail props go on after the wobble so small shapes keep their form.
  if (bp.details?.length) height = Math.max(height, addParts(b, g, bp.details));
  // Hand-modelled dressing: tables of goods, crates, buckets of flowers...
  if (bp.props?.length) height = Math.max(height, addDressings(b, g, bp.props, bp.goods ?? { shape: 'round', color: bp.palette.accent }, bp.palette.accent));
  return { body: b.build(), glow: g.vertexCount > 0 ? g.build() : null, height, smoke };
};
