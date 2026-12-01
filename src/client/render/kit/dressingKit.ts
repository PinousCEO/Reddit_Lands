import * as THREE from 'three';
import type { Dressing, GoodsShape } from '../../../shared/assets/blueprint';
import { GeoBuilder, ball, blob, cyl, mul, rbox, shadeHex, xf } from './builder';

/**
 * Hand-authored shop dressing: display tables, crates, buckets of flowers,
 * sacks, carts, signs... A generated building picks from these and says what
 * goods they hold, so what stands outside a player's shop is modelled with the
 * same care (and in the same style) as the founding village, instead of being
 * sculpted from raw boxes by a language model.
 * Origin on the ground, front towards +z, 1 unit = 1 tile.
 */

const WOOD = '#a97c57';
const WOOD_DARK = '#8a6244';
const CLOTH = '#f6ecd6';
const TIN = '#aeb9bf';
const GREEN = '#86bf6e';

const D = Math.PI / 180;

/** One piece of merchandise, about a hand's size, standing on `M`. */
const piece = (b: GeoBuilder, shape: GoodsShape, color: string, M: THREE.Matrix4, i: number): void => {
  const tint = shadeHex(color, 0.92 + ((i * 37) % 17) / 100);
  switch (shape) {
    case 'round':
      b.add(ball(0.062, 1), tint, mul(M, xf(0, 0.058, 0, 0, i, 0, 1, 0.92, 1)));
      break;
    case 'lumpy':
      b.add(blob(0.066, 1, 0.3, i + 3), tint, mul(M, xf(0, 0.05, 0, 0, i * 1.3, 0, 1.25, 0.8, 0.95)));
      break;
    case 'long':
      b.add(cyl(0.022, 0.03, 0.2, 7), tint, mul(M, xf(0, 0.03, 0, Math.PI / 2, 0, (i % 3) * 0.3 - 0.3)));
      break;
    case 'loaf':
      b.add(rbox(0.17, 0.085, 0.095, 0.04), tint, mul(M, xf(0, 0.045, 0, 0, (i % 3) * 0.25 - 0.25, 0)));
      break;
    case 'fish':
      b.add(ball(0.06, 1), tint, mul(M, xf(0, 0.035, 0, 0, 0, 0, 1.9, 0.55, 0.8)));
      b.add(new THREE.ConeGeometry(0.045, 0.07, 5), shadeHex(color, 0.82), mul(M, xf(0.14, 0.035, 0, 0, 0, Math.PI / 2, 1, 1, 0.5)));
      break;
    case 'flower':
      b.add(cyl(0.008, 0.008, 0.2, 5), GREEN, mul(M, xf(0, 0.1, 0, ((i % 3) - 1) * 0.12, 0, ((i % 2) - 0.5) * 0.2)));
      b.add(ball(0.05, 1), tint, mul(M, xf(((i % 2) - 0.5) * 0.03, 0.22, ((i % 3) - 1) * 0.02)), { sway: () => 0.5 });
      break;
    case 'leafy':
      b.add(blob(0.075, 1, 0.35, i), tint, mul(M, xf(0, 0.06, 0, 0, i, 0, 1, 0.8, 1)), { sway: () => 0.35 });
      break;
    case 'bottle':
      b.add(cyl(0.032, 0.036, 0.13, 8), tint, mul(M, xf(0, 0.065, 0)));
      b.add(cyl(0.013, 0.02, 0.06, 6), shadeHex(color, 0.85), mul(M, xf(0, 0.16, 0)));
      break;
    case 'box':
      b.add(rbox(0.12, 0.09 + (i % 2) * 0.02, 0.12, 0.02), tint, mul(M, xf(0, 0.05, 0, 0, (i % 4) * 0.2, 0)));
      break;
  }
};

/** Heaps `n` pieces on a w x d patch at height y: a neat bottom layer, then a few on top. */
const heap = (b: GeoBuilder, M: THREE.Matrix4, shape: GoodsShape, color: string, w: number, d: number, y: number, cols: number, rows: number): void => {
  let i = 0;
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) piece(b, shape, color, mul(M, xf((c + 0.5 - cols / 2) * (w / cols), y, (r + 0.5 - rows / 2) * (d / rows))), i++);
  if (shape === 'flower' || shape === 'bottle') return;
  for (let r = 0; r < rows - 1; r++)
    for (let c = 0; c < cols - 1; c += 2) piece(b, shape, color, mul(M, xf((c + 1 - cols / 2) * (w / cols), y + 0.085, (r + 1 - rows / 2) * (d / rows))), i++);
};

type Draw = (b: GeoBuilder, g: GeoBuilder, M: THREE.Matrix4, goods: { shape: GoodsShape; color: string }, color: string) => number;

const DRAW: Record<Dressing['kind'], Draw> = {
  // A cloth-topped market table with the goods laid out on it.
  table: (b, _g, M, goods) => {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.add(cyl(0.025, 0.03, 0.34, 6), WOOD_DARK, mul(M, xf(sx * 0.4, 0.17, sz * 0.17)));
    b.add(rbox(0.94, 0.05, 0.46, 0.02), WOOD, mul(M, xf(0, 0.36, 0)), { shade: [0.9, 1.05] });
    b.add(rbox(0.98, 0.02, 0.5, 0.01), CLOTH, mul(M, xf(0, 0.392, 0)));
    b.add(rbox(0.98, 0.1, 0.012, 0.005), CLOTH, mul(M, xf(0, 0.345, 0.25)));
    heap(b, M, goods.shape, goods.color, 0.84, 0.36, 0.4, 5, 2);
    return 0.62;
  },
  // A slatted wooden crate, heaped full.
  crate: (b, _g, M, goods) => {
    b.add(rbox(0.44, 0.04, 0.34, 0.012), WOOD_DARK, mul(M, xf(0, 0.02, 0)));
    for (const sz of [-1, 1]) for (const y of [0.1, 0.22]) b.add(rbox(0.44, 0.075, 0.022, 0.008), WOOD, mul(M, xf(0, y, sz * 0.16)), { shade: [0.9, 1.06] });
    for (const sx of [-1, 1]) for (const y of [0.1, 0.22]) b.add(rbox(0.022, 0.075, 0.32, 0.008), WOOD, mul(M, xf(sx * 0.21, y, 0)), { shade: [0.9, 1.06] });
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.add(rbox(0.03, 0.28, 0.03, 0.008), WOOD_DARK, mul(M, xf(sx * 0.205, 0.14, sz * 0.155)));
    heap(b, M, goods.shape, goods.color, 0.36, 0.26, 0.2, 3, 2);
    return 0.42;
  },
  // A tied sack, open at the top, with goods spilling beside it.
  sack: (b, _g, M, goods) => {
    b.add(blob(0.17, 2, 0.16, 5), '#d8c7a0', mul(M, xf(0, 0.18, 0, 0, 0, 0, 1, 1.25, 1)), { shade: [0.82, 1.06] });
    b.add(new THREE.TorusGeometry(0.11, 0.022, 6, 14), '#c4b188', mul(M, xf(0, 0.37, 0, Math.PI / 2)));
    heap(b, M, goods.shape, goods.color, 0.17, 0.1, 0.36, 2, 1);
    piece(b, goods.shape, goods.color, mul(M, xf(0.22, 0, 0.12)), 4);
    piece(b, goods.shape, goods.color, mul(M, xf(0.17, 0, -0.1)), 5);
    return 0.48;
  },
  // A tin bucket of cut flowers (or anything that stands upright).
  bucket: (b, _g, M, goods) => {
    b.add(cyl(0.13, 0.1, 0.22, 12), TIN, mul(M, xf(0, 0.11, 0)), { shade: [0.85, 1.08] });
    b.add(new THREE.TorusGeometry(0.13, 0.012, 5, 14), shadeHex(TIN, 0.85), mul(M, xf(0, 0.22, 0, Math.PI / 2)));
    const shape: GoodsShape = goods.shape === 'flower' || goods.shape === 'long' || goods.shape === 'bottle' ? goods.shape : 'flower';
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      const r = i === 0 ? 0 : 0.07;
      piece(b, shape, goods.color, mul(M, xf(Math.cos(a) * r, 0.19 + (i % 2) * 0.04, Math.sin(a) * r)), i);
    }
    return 0.5;
  },
  // A banded barrel with a few goods on its lid.
  barrel: (b, _g, M, goods) => {
    b.add(cyl(0.15, 0.15, 0.36, 12), WOOD, mul(M, xf(0, 0.18, 0, 0, 0, 0, 1, 1, 1)), { shade: [0.84, 1.05] });
    b.add(cyl(0.165, 0.165, 0.12, 12), shadeHex(WOOD, 1.04), mul(M, xf(0, 0.18, 0)));
    for (const y of [0.07, 0.29]) b.add(new THREE.TorusGeometry(0.153, 0.012, 5, 16), '#6f6058', mul(M, xf(0, y, 0, Math.PI / 2)));
    heap(b, M, goods.shape, goods.color, 0.2, 0.2, 0.36, 2, 2);
    return 0.5;
  },
  // A long wooden planter full of blooms.
  planter: (b, _g, M, goods, color) => {
    b.add(rbox(0.78, 0.2, 0.24, 0.03), WOOD, mul(M, xf(0, 0.1, 0)), { shade: [0.86, 1.05] });
    b.add(rbox(0.72, 0.03, 0.18, 0.01), '#6b5a48', mul(M, xf(0, 0.2, 0)));
    for (let i = 0; i < 5; i++) {
      const x = (i - 2) * 0.15;
      b.add(blob(0.085, 1, 0.3, i), GREEN, mul(M, xf(x, 0.25, ((i % 2) - 0.5) * 0.04)), { sway: () => 0.4 });
      b.add(ball(0.045, 1), i % 2 === 0 ? goods.color : color, mul(M, xf(x + 0.02, 0.34, ((i % 2) - 0.5) * 0.06)), { sway: () => 0.6 });
    }
    return 0.42;
  },
  // A stepped display stand: three tiers of goods.
  shelf: (b, _g, M, goods) => {
    for (let t = 0; t < 3; t++) {
      b.add(rbox(0.8, 0.035, 0.2, 0.012), WOOD, mul(M, xf(0, 0.16 + t * 0.2, -0.14 + t * -0.02 + (2 - t) * 0.14)), { shade: [0.9, 1.05] });
      heap(b, M, goods.shape, goods.color, 0.7, 0.12, 0.18 + t * 0.2, 4, 1);
    }
    for (const sx of [-1, 1]) b.add(rbox(0.035, 0.62, 0.36, 0.012), WOOD_DARK, mul(M, xf(sx * 0.4, 0.31, 0, -0.12)));
    return 0.78;
  },
  // A two-wheeled market cart, loaded.
  cart: (b, _g, M, goods, color) => {
    b.add(rbox(0.84, 0.06, 0.48, 0.02), WOOD, mul(M, xf(0, 0.3, 0)), { shade: [0.88, 1.05] });
    for (const sz of [-1, 1]) b.add(rbox(0.84, 0.12, 0.03, 0.01), WOOD_DARK, mul(M, xf(0, 0.38, sz * 0.24)));
    for (const sx of [-1, 1]) b.add(rbox(0.03, 0.12, 0.48, 0.01), WOOD_DARK, mul(M, xf(sx * 0.42, 0.38, 0)));
    for (const sz of [-1, 1]) {
      b.add(new THREE.TorusGeometry(0.17, 0.028, 6, 16), '#6f6058', mul(M, xf(-0.12, 0.19, sz * 0.29)));
      b.add(cyl(0.03, 0.03, 0.05, 6), '#6f6058', mul(M, xf(-0.12, 0.19, sz * 0.29, Math.PI / 2)));
    }
    b.add(cyl(0.02, 0.02, 0.3, 5), WOOD_DARK, mul(M, xf(0.32, 0.15, 0.18)));
    b.add(rbox(0.5, 0.03, 0.03, 0.01), WOOD_DARK, mul(M, xf(0.66, 0.33, 0)));
    // A small striped canopy in the shop's own colour.
    for (const sx of [-1, 1]) b.add(cyl(0.012, 0.012, 0.52, 5), WOOD_DARK, mul(M, xf(sx * 0.39, 0.66, -0.2)));
    for (let i = 0; i < 6; i++) b.add(rbox(0.145, 0.025, 0.5, 0.008), i % 2 === 0 ? color : CLOTH, mul(M, xf((i - 2.5) * 0.145, 0.92, 0, 0.16)));
    heap(b, M, goods.shape, goods.color, 0.72, 0.36, 0.33, 4, 2);
    return 0.98;
  },
  // A low box of crushed ice with the catch laid on it.
  icebox: (b, _g, M, goods) => {
    b.add(rbox(0.7, 0.2, 0.42, 0.03), '#f4f1ea', mul(M, xf(0, 0.1, 0)), { shade: [0.9, 1.04] });
    b.add(rbox(0.64, 0.05, 0.36, 0.02), '#d4eef4', mul(M, xf(0, 0.2, 0, 0.1)));
    heap(b, mul(M, xf(0, 0, 0, 0.1)), goods.shape, goods.color, 0.56, 0.28, 0.225, 3, 2);
    return 0.4;
  },
  // A folding board on the pavement, painted with what is sold.
  aboard: (b, _g, M, goods, color) => {
    for (const s of [-1, 1]) b.add(rbox(0.34, 0.5, 0.025, 0.012), '#fff6e6', mul(M, xf(0, 0.25, s * 0.07, s * -0.24)), { shade: [0.94, 1.04] });
    for (const s of [-1, 1]) b.add(rbox(0.38, 0.04, 0.035, 0.012), color, mul(M, xf(0, 0.49, s * 0.015, s * -0.24)));
    // The painted emblem: one big piece of the goods, flattened onto the board.
    piece(b, goods.shape === 'flower' ? 'round' : goods.shape, goods.color, mul(M, xf(0, 0.2, 0.1, Math.PI / 2 - 0.24, 0, 0, 1.6, 0.35, 1.6)), 0);
    return 0.52;
  },
  // A round cafe table with two stools under a parasol.
  cafe_table: (b, _g, M, _goods, color) => {
    b.add(cyl(0.24, 0.24, 0.035, 16), '#fbf2e2', mul(M, xf(0, 0.36, 0)));
    b.add(cyl(0.025, 0.035, 0.36, 8), '#7c8a91', mul(M, xf(0, 0.18, 0)));
    for (const sx of [-1, 1]) {
      b.add(cyl(0.085, 0.085, 0.03, 10), WOOD, mul(M, xf(sx * 0.36, 0.22, 0.06)));
      b.add(cyl(0.02, 0.03, 0.22, 6), WOOD_DARK, mul(M, xf(sx * 0.36, 0.11, 0.06)));
    }
    b.add(cyl(0.014, 0.014, 0.86, 6), '#e9dcc4', mul(M, xf(0, 0.8, 0)));
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      b.add(new THREE.ConeGeometry(0.46, 0.18, 3, 1, false, a, Math.PI / 4), i % 2 === 0 ? color : CLOTH, mul(M, xf(0, 1.18, 0)), { sway: () => 0.25 });
    }
    return 1.28;
  },
  // A round shrub in a clay pot.
  pot: (b, _g, M, goods) => {
    b.add(cyl(0.13, 0.09, 0.18, 10), '#c98a66', mul(M, xf(0, 0.09, 0)), { shade: [0.86, 1.06] });
    b.add(blob(0.2, 2, 0.22, 2), GREEN, mul(M, xf(0, 0.36, 0)), { shade: [0.75, 1.12], sway: () => 0.4 });
    for (let i = 0; i < 4; i++) {
      const a = i * 1.7;
      b.add(ball(0.035, 1), goods.color, mul(M, xf(Math.cos(a) * 0.14, 0.4 + (i % 2) * 0.08, Math.sin(a) * 0.14)), { sway: () => 0.5 });
    }
    return 0.58;
  },
  // A lantern on a short post; it glows at dusk.
  lantern: (b, g, M) => {
    b.add(cyl(0.02, 0.03, 0.7, 6), '#59646e', mul(M, xf(0, 0.35, 0)));
    b.add(cyl(0.08, 0.06, 0.03, 8), '#59646e', mul(M, xf(0, 0.71, 0)));
    g.add(rbox(0.11, 0.14, 0.11, 0.03), '#ffe2a0', mul(M, xf(0, 0.8, 0)));
    b.add(new THREE.ConeGeometry(0.11, 0.08, 4), '#59646e', mul(M, xf(0, 0.91, 0, 0, Math.PI / 4)));
    return 0.96;
  },
};

/** Ground each kind of dressing needs, as [width, depth] in tiles (used to keep them out of walls). */
export const DRESSING_SIZE: Record<Dressing['kind'], [number, number]> = {
  table: [1.0, 0.52],
  crate: [0.46, 0.36],
  sack: [0.5, 0.4],
  bucket: [0.3, 0.3],
  barrel: [0.34, 0.34],
  planter: [0.8, 0.26],
  shelf: [0.86, 0.4],
  cart: [1.2, 0.6],
  icebox: [0.72, 0.44],
  aboard: [0.4, 0.3],
  cafe_table: [0.9, 0.6],
  pot: [0.42, 0.42],
  lantern: [0.2, 0.2],
};

/** Adds every dressing of a blueprint. Returns the tallest point. */
export const addDressings = (b: GeoBuilder, g: GeoBuilder, list: readonly Dressing[], fallback: { shape: GoodsShape; color: string }, accent: string): number => {
  let top = 0;
  for (const d of list) {
    const M = xf(d.pos[0], 0, d.pos[1], 0, (d.rot ?? 0) * D, 0);
    top = Math.max(top, DRAW[d.kind](b, g, M, d.goods ?? fallback, d.color ?? accent));
  }
  return top;
};
