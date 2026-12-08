import * as THREE from 'three';
import type { PropKind } from '../../../shared/assets/catalog';
import { GeoBuilder, ball, blob, cyl, rbox, shadeHex, xf } from './builder';
import type { KitModel } from './buildingKit';

/**
 * Hand-authored procedural props. Same conventions as the building kit:
 * origin on the ground at the footprint center, 1 unit = 1 tile.
 */

const WOOD = '#a97c57';
const WOOD_DARK = '#8a6244';
const STONE = '#bdb6aa';
const GLOW = '#ffe2a0';

const swayAbove = (y0: number, y1: number) => (y: number): number => Math.min(1, Math.max(0, (y - y0) / (y1 - y0)));

const canopy = (b: GeoBuilder, cx: number, cy: number, cz: number, r: number, color: THREE.ColorRepresentation, seed: number, treeH: number): void => {
  const center = new THREE.Vector3(cx, cy - r * 0.25, cz);
  b.add(blob(r, r > 0.42 ? 3 : 2, 0.2, seed), color, xf(cx, cy, cz, 0, seed, 0, 1, 0.9, 1), {
    shade: [0.7, 1.14],
    sway: swayAbove(0.2, treeH),
    puff: { center, amount: 0.75 },
  });
};

const treeRound = (variant: number): GeoBuilder => {
  const b = new GeoBuilder();
  const h = 1.55;
  b.add(cyl(0.07, 0.12, 0.8, 8), '#9b7355', xf(0, 0.4, 0, 0, 0, 0.04), { shade: [0.8, 1.05], sway: swayAbove(0.2, h) });
  b.add(cyl(0.035, 0.055, 0.36, 6), '#9b7355', xf(0.14, 0.72, 0.02, 0, 0, -0.75), { sway: swayAbove(0.2, h) });
  const greens = ['#86bf6e', '#9acb72', '#78b672', '#a8d17c'];
  const lumps: [number, number, number, number][] = [
    [0, 1.02, 0, 0.48],
    [0.3, 0.9, 0.12, 0.34],
    [-0.28, 0.92, -0.1, 0.36],
    [0.05, 0.86, -0.3, 0.32],
    [-0.08, 0.84, 0.3, 0.3],
    [0.08, 1.32, 0.02, 0.33],
  ];
  lumps.forEach(([x, y, z, r], i) => canopy(b, x, y, z, r, greens[(i + variant) % greens.length], i * 1.7 + variant, h));
  return b;
};

const treeBlossom = (): GeoBuilder => {
  const b = new GeoBuilder();
  const h = 1.3;
  b.add(cyl(0.055, 0.1, 0.7, 8), '#8f6a58', xf(0, 0.35, 0, 0, 0, -0.07), { shade: [0.8, 1.05], sway: swayAbove(0.2, h) });
  b.add(cyl(0.03, 0.05, 0.34, 6), '#8f6a58', xf(-0.13, 0.62, 0.03, 0, 0, 0.8), { sway: swayAbove(0.2, h) });
  const pinks = ['#f7c1cf', '#f4a9bd', '#fbd7dd', '#f6b6b0'];
  const lumps: [number, number, number, number][] = [
    [0, 0.92, 0, 0.4],
    [0.27, 0.84, 0.08, 0.28],
    [-0.27, 0.8, -0.06, 0.3],
    [0.02, 0.8, -0.26, 0.26],
    [-0.04, 0.78, 0.26, 0.25],
    [0.04, 1.16, 0, 0.27],
  ];
  lumps.forEach(([x, y, z, r], i) => canopy(b, x, y, z, r, pinks[i % pinks.length], i * 2.3 + 5, h));
  return b;
};

const treePine = (): GeoBuilder => {
  const b = new GeoBuilder();
  const h = 1.75;
  b.add(cyl(0.06, 0.1, 0.5, 8), '#8d6a50', xf(0, 0.25, 0), { shade: [0.8, 1.05] });
  const greens = ['#5f9f7c', '#6aab82', '#77b68a', '#86c092'];
  const tiers = 4;
  for (let i = 0; i < tiers; i++) {
    const u = i / tiers;
    const r = 0.48 * (1 - u * 0.68);
    const th = 0.52;
    const y = 0.42 + i * 0.33;
    const g = new THREE.ConeGeometry(r, th, 10, 2);
    const p = g.getAttribute('position');
    for (let k = 0; k < p.count; k++) {
      const a = Math.atan2(p.getZ(k), p.getX(k));
      const s = 1 + Math.sin(a * 5 + i * 1.3) * 0.07;
      p.setX(k, p.getX(k) * s);
      p.setZ(k, p.getZ(k) * s);
    }
    g.computeVertexNormals();
    b.add(g, greens[i], xf(0, y + th / 2, 0, 0, i * 0.7, 0), { shade: [0.74, 1.12], sway: swayAbove(0.3, h) });
  }
  return b;
};

const bush = (): GeoBuilder => {
  const b = new GeoBuilder();
  const greens = ['#7fb86f', '#94c672', '#6fae72'];
  const lumps: [number, number, number, number][] = [
    [0, 0.17, 0, 0.26],
    [0.2, 0.13, 0.06, 0.19],
    [-0.19, 0.14, -0.05, 0.2],
    [0.03, 0.12, 0.2, 0.17],
  ];
  lumps.forEach(([x, y, z, r], i) =>
    b.add(blob(r, 2, 0.14, i * 1.9), greens[i % 3], xf(x, y, z, 0, i, 0, 1, 0.82, 1), {
      shade: [0.72, 1.12],
      sway: swayAbove(0, 1.4),
      puff: { center: new THREE.Vector3(x, y - 0.1, z), amount: 0.75 },
    })
  );
  const berries = ['#f6a5b6', '#fff3d0', '#f7c873'];
  for (let i = 0; i < 7; i++) {
    const a = i * 2.4;
    b.add(ball(0.026, 1), berries[i % 3], xf(Math.cos(a) * 0.2, 0.2 + (i % 3) * 0.05, Math.sin(a) * 0.2), { sway: 0.1 });
  }
  return b;
};

const rock = (): GeoBuilder => {
  const b = new GeoBuilder();
  b.add(blob(0.24, 2, 0.2, 2.2), '#b8b3aa', xf(0, 0.1, 0, 0, 0, 0, 1.15, 0.72, 1), { shade: [0.78, 1.08] });
  b.add(blob(0.14, 2, 0.2, 5.1), '#c6c0b4', xf(0.22, 0.06, 0.1, 0, 1, 0, 1, 0.75, 1.1), { shade: [0.8, 1.08] });
  b.add(blob(0.09, 1, 0.2, 7.7), '#aaa69f', xf(-0.2, 0.04, 0.16, 0, 2, 0, 1, 0.7, 1), { shade: [0.8, 1.08] });
  return b;
};

const bench = (): GeoBuilder => {
  const b = new GeoBuilder();
  for (let i = 0; i < 3; i++) b.add(rbox(0.74, 0.03, 0.085, 0.012), WOOD, xf(0, 0.22, -0.1 + i * 0.1), { shade: [0.95, 1.05] });
  for (let i = 0; i < 2; i++) b.add(rbox(0.74, 0.085, 0.03, 0.012), WOOD, xf(0, 0.33 + i * 0.1, -0.17, -0.18, 0, 0));
  for (const sx of [-1, 1]) {
    b.add(rbox(0.05, 0.22, 0.3, 0.015), '#6f7f86', xf(sx * 0.3, 0.11, 0));
    b.add(rbox(0.05, 0.3, 0.04, 0.015), '#6f7f86', xf(sx * 0.3, 0.33, -0.17, -0.18, 0, 0));
  }
  return b;
};

const lamp = (): { b: GeoBuilder; g: GeoBuilder } => {
  const b = new GeoBuilder();
  const g = new GeoBuilder();
  const iron = '#59646e';
  b.add(cyl(0.07, 0.09, 0.08, 10), iron, xf(0, 0.04, 0));
  b.add(cyl(0.022, 0.03, 1.0, 8), iron, xf(0, 0.55, 0), { shade: [0.85, 1.1] });
  b.add(cyl(0.012, 0.012, 0.22, 6), iron, xf(0.1, 1.06, 0, 0, 0, Math.PI / 2));
  b.add(cyl(0.012, 0.012, 0.08, 6), iron, xf(0.2, 1.02, 0));
  b.add(new THREE.ConeGeometry(0.1, 0.07, 10), iron, xf(0.2, 0.985, 0));
  g.add(ball(0.06, 1), GLOW, xf(0.2, 0.92, 0, 0, 0, 0, 1, 1.15, 1));
  return { b, g };
};

const fence = (): GeoBuilder => {
  const b = new GeoBuilder();
  const white = '#fbf2e2';
  for (let i = 0; i < 5; i++) {
    const x = -0.4 + i * 0.2;
    b.add(rbox(0.07, 0.34 + (i % 2) * 0.02, 0.03, 0.012), white, xf(x, 0.19, 0, 0, 0, (i % 3 - 1) * 0.03), { shade: [0.86, 1.04] });
  }
  for (const y of [0.12, 0.27]) b.add(rbox(1.0, 0.04, 0.025, 0.01), white, xf(0, y, -0.02));
  return b;
};

const well = (): GeoBuilder => {
  const b = new GeoBuilder();
  b.add(cyl(0.3, 0.33, 0.34, 14), STONE, xf(0, 0.17, 0), { shade: [0.8, 1.06] });
  b.add(cyl(0.24, 0.24, 0.02, 14), '#6fb7c9', xf(0, 0.29, 0));
  b.add(new THREE.TorusGeometry(0.3, 0.04, 6, 14), shadeHex(STONE, 1.06), xf(0, 0.34, 0, Math.PI / 2));
  for (const sx of [-1, 1]) b.add(rbox(0.05, 0.62, 0.05, 0.012), WOOD, xf(sx * 0.27, 0.62, 0));
  b.add(cyl(0.025, 0.025, 0.6, 6), WOOD_DARK, xf(0, 0.8, 0, 0, 0, Math.PI / 2));
  for (const sgn of [1, -1]) b.add(rbox(0.8, 0.04, 0.3, 0.015), '#d9826a', xf(0, 0.98, sgn * 0.11, sgn * 0.6, 0, 0), { shade: [0.9, 1.05] });
  b.add(rbox(0.1, 0.11, 0.1, 0.02), WOOD_DARK, xf(0.02, 0.56, 0));
  b.add(cyl(0.006, 0.006, 0.2, 4), '#6b5b4b', xf(0.02, 0.7, 0));
  return b;
};

const stall = (): GeoBuilder => {
  const b = new GeoBuilder();
  b.add(rbox(1.5, 0.36, 0.62, 0.03), WOOD, xf(0, 0.2, 0), { shade: [0.84, 1.04] });
  b.add(rbox(1.58, 0.05, 0.7, 0.02), '#f1e3c8', xf(0, 0.4, 0));
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.add(cyl(0.022, 0.022, 1.12, 6), WOOD_DARK, xf(sx * 0.72, 0.56, sz * 0.28));
  const n = 8;
  for (let i = 0; i < n; i++) {
    const col = i % 2 === 0 ? '#f0a9a4' : '#fff6e6';
    const x = (i + 0.5 - n / 2) * (1.66 / n);
    for (const sgn of [1, -1])
      b.add(rbox(1.66 / n, 0.03, 0.5, 0.01), col, xf(x, 1.2, sgn * 0.21, sgn * 0.42, 0, 0), { shade: [0.9, 1.05] });
  }
  // Produce.
  const fruit = ['#f2a04e', '#e8706a', '#f4d35e', '#9fcf7a'];
  for (let k = 0; k < 4; k++) {
    const bx = -0.54 + k * 0.36;
    b.add(rbox(0.3, 0.08, 0.4, 0.02), WOOD_DARK, xf(bx, 0.46, 0.04, 0.12, 0, 0));
    for (let i = 0; i < 6; i++)
      b.add(ball(0.055, 1), fruit[k], xf(bx - 0.08 + (i % 3) * 0.08, 0.52 + (i > 2 ? 0.03 : 0), -0.04 + Math.floor(i / 3) * 0.13));
  }
  return b;
};

const tableSet = (): GeoBuilder => {
  const b = new GeoBuilder();
  b.add(cyl(0.26, 0.26, 0.035, 16), '#fbf2e2', xf(0, 0.36, 0));
  b.add(cyl(0.025, 0.035, 0.36, 8), '#7c8a91', xf(0, 0.18, 0));
  b.add(cyl(0.12, 0.14, 0.025, 10), '#7c8a91', xf(0, 0.012, 0));
  // Parasol.
  b.add(cyl(0.014, 0.014, 0.9, 6), '#e9dcc4', xf(0, 0.8, 0));
  const cols = ['#f4b8a8', '#fff6e6'];
  for (let i = 0; i < 8; i++) {
    const g = new THREE.CylinderGeometry(0.02, 0.5, 0.2, 8, 1, true, (i / 8) * Math.PI * 2, Math.PI / 4);
    b.add(g, cols[i % 2], xf(0, 1.17, 0), { shade: [0.9, 1.08] });
  }
  b.add(ball(0.03, 1), '#fff6e6', xf(0, 1.29, 0));
  for (let i = 0; i < 2; i++) {
    const a = i * Math.PI + 0.5;
    const cx = Math.cos(a) * 0.38;
    const cz = Math.sin(a) * 0.38;
    b.add(cyl(0.11, 0.11, 0.03, 10), '#8fbfb4', xf(cx, 0.21, cz));
    b.add(cyl(0.015, 0.02, 0.2, 6), '#7c8a91', xf(cx, 0.1, cz));
    b.add(rbox(0.2, 0.2, 0.025, 0.012), '#8fbfb4', xf(cx + Math.cos(a) * 0.1, 0.33, cz + Math.sin(a) * 0.1, 0, -a + Math.PI / 2, 0));
  }
  b.add(cyl(0.03, 0.025, 0.05, 8), '#f6a5b6', xf(0.08, 0.4, 0.05));
  b.add(cyl(0.03, 0.025, 0.05, 8), '#f7c873', xf(-0.1, 0.4, -0.04));
  return b;
};

/** Footprint 1x4 running along +z (out to sea). Deck sits above water level. */
const pier = (): GeoBuilder => {
  const b = new GeoBuilder();
  const len = 4;
  const n = 15;
  for (let i = 0; i < n; i++) {
    const z = -len / 2 + (i + 0.5) * (len / n);
    b.add(rbox(0.74 + (i % 3) * 0.03, 0.045, (len / n) * 0.9, 0.012), i % 2 ? WOOD : shadeHex(WOOD, 1.08), xf(0, 0.2, z, 0, (i % 4 - 1.5) * 0.012, 0), {
      shade: [0.92, 1.05],
    });
  }
  for (const sx of [-1, 1]) {
    b.add(rbox(0.05, 0.05, len, 0.012), WOOD_DARK, xf(sx * 0.3, 0.155, 0));
    for (let i = 0; i < 4; i++) {
      const z = -len / 2 + 0.45 + i * 1.05;
      b.add(cyl(0.05, 0.055, 1.1, 8), WOOD_DARK, xf(sx * 0.36, -0.2, z), { shade: [0.7, 1.05] });
      b.add(cyl(0.058, 0.058, 0.03, 8), '#f1e3c8', xf(sx * 0.36, 0.36, z));
    }
  }
  // Mooring rope coil + crate at the end.
  b.add(new THREE.TorusGeometry(0.09, 0.03, 6, 12), '#e6d3a8', xf(0.2, 0.25, len / 2 - 0.4, Math.PI / 2));
  b.add(rbox(0.22, 0.2, 0.22, 0.02), '#c79a6b', xf(-0.2, 0.33, len / 2 - 0.6, 0, 0.3, 0), { shade: [0.88, 1.05] });
  return b;
};

/** Footprint 1x2, floating: origin at the water line. */
const boat = (): GeoBuilder => {
  const b = new GeoBuilder();
  const hull = new THREE.SphereGeometry(1, 16, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2);
  b.add(hull, '#f7efe0', xf(0, 0.13, 0, 0, 0, 0, 0.3, 0.26, 0.78), { shade: [0.82, 1.05] });
  b.add(new THREE.TorusGeometry(1, 0.06, 6, 20), '#e58f7e', xf(0, 0.13, 0, Math.PI / 2, 0, 0, 0.3, 0.78, 0.5));
  // The hull is an open shell that reaches below the water line. Floorboards above the waves close it,
  // so the sea is never seen inside the boat from above.
  b.add(cyl(1, 1, 0.02, 20), shadeHex(WOOD, 0.9), xf(0, 0.085, 0, 0, 0, 0, 0.285, 1, 0.75));
  for (const z of [-0.25, 0.22]) b.add(rbox(0.5, 0.03, 0.12, 0.01), WOOD, xf(0, 0.115, z));
  b.add(cyl(0.012, 0.012, 0.8, 5), WOOD_DARK, xf(0.24, 0.16, 0.02, 0.2, 0, 1.25));
  b.add(rbox(0.09, 0.015, 0.2, 0.006), WOOD_DARK, xf(0.6, 0.05, 0.1, 0.2, 0, 1.25));
  return b;
};

const fountain = (): GeoBuilder => {
  const b = new GeoBuilder();
  b.add(cyl(0.86, 0.9, 0.2, 24), STONE, xf(0, 0.1, 0), { shade: [0.82, 1.06] });
  b.add(new THREE.TorusGeometry(0.84, 0.06, 8, 28), shadeHex(STONE, 1.07), xf(0, 0.22, 0, Math.PI / 2));
  b.add(cyl(0.78, 0.78, 0.04, 24), '#86cfd6', xf(0, 0.2, 0));
  b.add(cyl(0.09, 0.14, 0.5, 12), STONE, xf(0, 0.42, 0), { shade: [0.86, 1.06] });
  b.add(cyl(0.36, 0.12, 0.1, 18), shadeHex(STONE, 1.05), xf(0, 0.7, 0));
  b.add(cyl(0.33, 0.33, 0.03, 18), '#9bdbe0', xf(0, 0.75, 0));
  b.add(cyl(0.05, 0.07, 0.26, 10), STONE, xf(0, 0.86, 0));
  b.add(ball(0.075, 1), '#f3d38a', xf(0, 1.03, 0));
  return b;
};

const signpost = (): GeoBuilder => {
  const b = new GeoBuilder();
  b.add(cyl(0.03, 0.04, 0.9, 7), WOOD_DARK, xf(0, 0.45, 0, 0, 0, 0.03));
  b.add(rbox(0.42, 0.13, 0.03, 0.012), '#f1e3c8', xf(0.13, 0.76, 0.02, 0, 0.15, 0.04));
  b.add(rbox(0.36, 0.12, 0.03, 0.012), '#cfe6dc', xf(-0.11, 0.58, 0.02, 0, -0.2, -0.05));
  return b;
};

const crates = (): GeoBuilder => {
  const b = new GeoBuilder();
  b.add(rbox(0.34, 0.3, 0.34, 0.02), '#c79a6b', xf(-0.12, 0.15, -0.08, 0, 0.2, 0), { shade: [0.85, 1.05] });
  b.add(rbox(0.26, 0.24, 0.26, 0.02), '#d4a877', xf(-0.1, 0.42, -0.07, 0, 0.6, 0), { shade: [0.88, 1.05] });
  b.add(cyl(0.15, 0.13, 0.38, 12), WOOD, xf(0.24, 0.19, 0.12), { shade: [0.84, 1.05] });
  for (const y of [0.08, 0.3]) b.add(cyl(0.155, 0.155, 0.03, 12, true), '#6f7f86', xf(0.24, y, 0.12));
  return b;
};

/** Where the print sits on the photo frame's easel: center, backward lean and picture size, in the prop's own space. */
export const PHOTO_FRAME_PICTURE = { y: 0.8, z: 0.02, lean: -0.16, front: 0.031, width: 0.62, height: 0.413 } as const;

/** An artist's easel holding a framed print, with a brass plaque on the ledge and a pot of flowers at its foot. */
const photoFrame = (): GeoBuilder => {
  const b = new GeoBuilder();
  const { y, z, lean } = PHOTO_FRAME_PICTURE;
  const leg = (from: THREE.Vector3, to: THREE.Vector3, r0: number, r1: number) => {
    const d = to.clone().sub(from);
    const len = d.length();
    const mid = from.clone().add(to).multiplyScalar(0.5);
    b.add(cyl(r1, r0, len, 7), WOOD, xf(mid.x, mid.y, mid.z, Math.atan2(d.z, d.y), 0, -Math.atan2(d.x, d.y)), { shade: [0.82, 1.06] });
  };
  for (const sx of [-1, 1]) {
    leg(new THREE.Vector3(sx * 0.25, 0, 0.1), new THREE.Vector3(sx * 0.17, 1.18, -0.12), 0.028, 0.021);
    b.add(cyl(0.032, 0.034, 0.03, 8), WOOD_DARK, xf(sx * 0.25, 0.015, 0.1));
  }
  leg(new THREE.Vector3(0, 0, -0.36), new THREE.Vector3(0, 1.1, -0.1), 0.024, 0.019);
  b.add(rbox(0.5, 0.028, 0.028, 0.008), WOOD_DARK, xf(0, 0.26, 0.052));
  // The ledge the frame stands on, with a lip that keeps it from sliding off.
  b.add(rbox(0.76, 0.035, 0.12, 0.01), WOOD, xf(0, 0.483, 0.07), { shade: [0.9, 1.06] });
  b.add(rbox(0.76, 0.03, 0.014, 0.006), WOOD_DARK, xf(0, 0.51, 0.128));
  b.add(rbox(0.19, 0.05, 0.012, 0.005), '#d6aa58', xf(0, 0.468, 0.137));
  for (const sx of [-1, 1]) b.add(ball(0.006, 0), '#8f6a33', xf(sx * 0.075, 0.468, 0.144));
  // Painted frame, gilded lip and a cream mat. The print lies on the mat (PHOTO_FRAME_PICTURE).
  b.add(rbox(0.8, 0.6, 0.05, 0.02), '#2f6f73', xf(0, y, z, lean), { shade: [0.88, 1.05] });
  b.add(rbox(0.7, 0.5, 0.054, 0.008), '#d9b06a', xf(0, y, z, lean));
  b.add(rbox(0.665, 0.465, 0.056, 0.004), '#fbf2e0', xf(0, y, z, lean));
  b.add(ball(0.03, 1), '#d9b06a', xf(0, y + 0.31 * Math.cos(lean), z + 0.31 * Math.sin(lean)));
  // A terracotta pot of daisies at the foot of the easel.
  b.add(cyl(0.075, 0.055, 0.12, 12), '#d98b6a', xf(0.3, 0.06, 0.26), { shade: [0.85, 1.05] });
  b.add(cyl(0.08, 0.08, 0.018, 12), '#e7a184', xf(0.3, 0.12, 0.26));
  b.add(blob(0.085, 1, 0.2, 7), '#7fb36c', xf(0.3, 0.19, 0.26, 0, 0, 0, 1, 0.8, 1), { sway: 0.4 });
  for (const [dx, dz, c] of [[0.04, 0.03, '#fff3d6'], [-0.035, 0.04, '#f6a5b6'], [0.01, -0.045, '#fff3d6']] as const)
    b.add(ball(0.022, 1), c, xf(0.3 + dx, 0.25, 0.26 + dz), { sway: 0.6 });
  return b;
};

export const buildPropModel = (kind: PropKind): KitModel => {
  let b: GeoBuilder;
  let g: GeoBuilder | null = null;
  switch (kind) {
    case 'tree_round':
      b = treeRound(0);
      break;
    case 'tree_blossom':
      b = treeBlossom();
      break;
    case 'tree_pine':
      b = treePine();
      break;
    case 'bush':
      b = bush();
      break;
    case 'rock':
      b = rock();
      break;
    case 'bench':
      b = bench();
      break;
    case 'lamp': {
      const l = lamp();
      b = l.b;
      g = l.g;
      break;
    }
    case 'fence':
      b = fence();
      break;
    case 'well':
      b = well();
      break;
    case 'stall':
      b = stall();
      break;
    case 'table_set':
      b = tableSet();
      break;
    case 'pier':
      b = pier();
      break;
    case 'boat':
      b = boat();
      break;
    case 'fountain':
      b = fountain();
      break;
    case 'signpost':
      b = signpost();
      break;
    case 'crates':
      b = crates();
      break;
    case 'photo_frame':
      b = photoFrame();
      break;
  }
  const body = b.build();
  return { body, glow: g && g.vertexCount > 0 ? g.build() : null, height: body.boundingBox ? body.boundingBox.max.y : 1 };
};
