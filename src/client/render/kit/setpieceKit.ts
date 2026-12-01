import * as THREE from 'three';
import type { SetPiece, SetPieceKind } from '../../../shared/assets/recipe';
import { GeoBuilder, ball, cyl, mul, rbox, shadeHex, xf } from './builder';

/**
 * Hand-modelled big structures that a pile of boxes and cylinders never gets
 * right: a ferris wheel, a lighthouse, a windmill, a carousel. A generated
 * landmark names one, says how tall it is and in which colours, and adds its
 * own base and surroundings with ordinary parts.
 * Local origin on the ground under the middle; the front faces +z; `size` is
 * the full height in tiles.
 */

const STONE = '#cfc8bb';
const STEEL = '#e9e4da';
const LAMP = '#ffe7a3';

/** A round rod from one point to another. */
const rod = (b: GeoBuilder, M: THREE.Matrix4, from: THREE.Vector3, to: THREE.Vector3, r: number, color: THREE.ColorRepresentation, seg = 8): void => {
  const dir = to.clone().sub(from);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  const m = new THREE.Matrix4().compose(from.clone().add(to).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1));
  b.add(cyl(r, r, dir.length(), seg), color, mul(M, m), { shade: [0.84, 1.08] });
};

type Draw = (b: GeoBuilder, g: GeoBuilder, M: THREE.Matrix4, H: number, color: string, accent: string) => void;

const DRAW: Record<SetPieceKind, Draw> = {
  // A wheel standing across the lot (seen from the front), on two A-frames, with cabins hanging level.
  ferris_wheel: (b, g, M, H, color, accent) => {
    const R = 0.42 * H;
    const hubY = 0.54 * H;
    const half = 0.07 * H;
    const v = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
    // Base slab and the two A-frames.
    b.add(rbox(R * 1.7, 0.05 * H, half * 5, 0.012 * H), STONE, mul(M, xf(0, 0.025 * H, 0)), { shade: [0.84, 1.05] });
    for (const z of [-half * 1.9, half * 1.9]) {
      for (const x of [-R * 0.62, R * 0.62]) rod(b, M, v(x, 0.05 * H, z), v(0, hubY, z * 0.75), 0.02 * H, STEEL);
      rod(b, M, v(-R * 0.34, hubY * 0.5, z * 0.88), v(R * 0.34, hubY * 0.5, z * 0.88), 0.012 * H, STEEL, 6);
    }
    // Axle and hub.
    rod(b, M, v(0, hubY, -half * 1.6), v(0, hubY, half * 1.6), 0.028 * H, shadeHex(STEEL, 0.9));
    for (const z of [-half, half]) b.add(cyl(0.07 * H, 0.07 * H, 0.02 * H, 16), accent, mul(M, xf(0, hubY, z, Math.PI / 2)));
    // Two rims and the spokes between hub and rim.
    const cabins = 8;
    for (const z of [-half, half]) {
      b.add(new THREE.TorusGeometry(R, 0.014 * H, 6, 40), color, mul(M, xf(0, hubY, z)), { shade: [0.9, 1.06] });
      b.add(new THREE.TorusGeometry(R * 0.55, 0.008 * H, 5, 28), STEEL, mul(M, xf(0, hubY, z)));
      for (let i = 0; i < cabins * 2; i++) {
        const a = (i / (cabins * 2)) * Math.PI * 2;
        rod(b, M, v(0, hubY, z), v(Math.cos(a) * R, hubY + Math.sin(a) * R, z), 0.006 * H, STEEL, 5);
      }
    }
    // Cabins: each hangs from a bar across the two rims and stays upright.
    for (let i = 0; i < cabins; i++) {
      const a = (i / cabins) * Math.PI * 2 + Math.PI / cabins;
      const x = Math.cos(a) * R;
      const y = hubY + Math.sin(a) * R;
      rod(b, M, v(x, y, -half), v(x, y, half), 0.008 * H, STEEL, 5);
      const tint = i % 2 === 0 ? accent : shadeHex(color, 1.05);
      b.add(rbox(0.12 * H, 0.1 * H, 0.11 * H, 0.03 * H), tint, mul(M, xf(x, y - 0.075 * H, 0)), { shade: [0.86, 1.08] });
      b.add(rbox(0.125 * H, 0.03 * H, 0.115 * H, 0.012 * H), '#fffaf0', mul(M, xf(x, y - 0.05 * H, 0)));
      b.add(cyl(0.075 * H, 0.085 * H, 0.02 * H, 10), shadeHex(tint, 0.82), mul(M, xf(x, y - 0.018 * H, 0)));
    }
    // Lights on the hub, and a little ticket booth in front.
    for (const z of [-half * 1.25, half * 1.25]) g.add(ball(0.03 * H, 1), LAMP, mul(M, xf(0, hubY, z)), { shade: [1, 1] });
    b.add(rbox(0.16 * H, 0.16 * H, 0.14 * H, 0.02 * H), '#fbf1dc', mul(M, xf(R * 0.72, 0.13 * H, half * 3.2)), { shade: [0.86, 1.06] });
    b.add(cyl(0, 0.13 * H, 0.08 * H, 4), accent, mul(M, xf(R * 0.72, 0.25 * H, half * 3.2, 0, Math.PI / 4)));
  },

  // A tapering round tower with bands, a gallery with a rail, a glass lamp room and a pointed roof.
  lighthouse: (b, g, M, H, color, accent) => {
    const towerH = 0.66 * H;
    const rBot = 0.17 * H;
    const rTop = 0.105 * H;
    const base = 0.07 * H;
    const rAt = (y: number): number => rBot + (rTop - rBot) * ((y - base) / towerH);
    b.add(cyl(rBot * 1.5, rBot * 1.62, base, 20), STONE, mul(M, xf(0, base / 2, 0)), { shade: [0.82, 1.05] });
    b.add(cyl(rTop, rBot, towerH, 24), color, mul(M, xf(0, base + towerH / 2, 0)), { shade: [0.84, 1.07] });
    // Two painted bands, following the taper.
    for (const f of [0.26, 0.64]) {
      const y0 = base + towerH * (f - 0.09);
      const y1 = base + towerH * (f + 0.09);
      b.add(cyl(rAt(y1) + 0.004 * H, rAt(y0) + 0.004 * H, y1 - y0, 24), accent, mul(M, xf(0, (y0 + y1) / 2, 0)), { shade: [0.86, 1.06] });
    }
    // Door and two windows on the front.
    b.add(rbox(0.07 * H, 0.12 * H, 0.03 * H, 0.012 * H), '#8a6a4c', mul(M, xf(0, base + 0.06 * H, rAt(base + 0.06 * H) - 0.004 * H)));
    for (const f of [0.45, 0.82]) {
      const y = base + towerH * f;
      b.add(rbox(0.04 * H, 0.06 * H, 0.02 * H, 0.01 * H), '#9fd3df', mul(M, xf(0, y, rAt(y) - 0.002 * H)));
    }
    // Gallery, rail, lamp room, roof.
    const deckY = base + towerH;
    b.add(cyl(rTop * 1.7, rTop * 1.45, 0.03 * H, 20), STONE, mul(M, xf(0, deckY + 0.015 * H, 0)), { shade: [0.84, 1.05] });
    b.add(new THREE.TorusGeometry(rTop * 1.6, 0.007 * H, 5, 24), '#4f5a66', mul(M, xf(0, deckY + 0.085 * H, 0, Math.PI / 2)));
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      b.add(cyl(0.005 * H, 0.005 * H, 0.06 * H, 5), '#4f5a66', mul(M, xf(Math.cos(a) * rTop * 1.6, deckY + 0.055 * H, Math.sin(a) * rTop * 1.6)));
    }
    const lampH = 0.12 * H;
    g.add(cyl(rTop * 0.82, rTop * 0.82, lampH, 14), LAMP, mul(M, xf(0, deckY + 0.03 * H + lampH / 2, 0)), { shade: [1, 1] });
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      b.add(cyl(0.008 * H, 0.008 * H, lampH, 5), '#4f5a66', mul(M, xf(Math.cos(a) * rTop * 0.86, deckY + 0.03 * H + lampH / 2, Math.sin(a) * rTop * 0.86)));
    }
    const roofY = deckY + 0.03 * H + lampH;
    b.add(cyl(rTop * 1.05, rTop * 1.05, 0.015 * H, 16), '#4f5a66', mul(M, xf(0, roofY + 0.007 * H, 0)));
    b.add(cyl(0, rTop * 1.1, 0.11 * H, 16), accent, mul(M, xf(0, roofY + 0.07 * H, 0)), { shade: [0.84, 1.08] });
    b.add(ball(0.014 * H, 1), '#f3d38a', mul(M, xf(0, roofY + 0.135 * H, 0)));
  },

  // A stout tapering mill with a turning cap and four latticed sails on the front.
  windmill: (b, _g, M, H, color, accent) => {
    const bodyH = 0.62 * H;
    b.add(cyl(0.2 * H, 0.22 * H, 0.05 * H, 16), STONE, mul(M, xf(0, 0.025 * H, 0)), { shade: [0.82, 1.05] });
    b.add(cyl(0.12 * H, 0.19 * H, bodyH, 8), color, mul(M, xf(0, 0.05 * H + bodyH / 2, 0, 0, Math.PI / 8)), { shade: [0.84, 1.07] });
    b.add(rbox(0.07 * H, 0.12 * H, 0.03 * H, 0.012 * H), '#8a6a4c', mul(M, xf(0, 0.11 * H, 0.18 * H)));
    b.add(rbox(0.05 * H, 0.06 * H, 0.02 * H, 0.01 * H), '#9fd3df', mul(M, xf(0, 0.4 * H, 0.145 * H)));
    b.add(cyl(0.04 * H, 0.14 * H, 0.12 * H, 8), accent, mul(M, xf(0, 0.05 * H + bodyH + 0.06 * H, 0, 0, Math.PI / 8)), { shade: [0.84, 1.08] });
    const hubY = 0.05 * H + bodyH * 0.9;
    const hubZ = 0.16 * H;
    b.add(cyl(0.03 * H, 0.03 * H, 0.08 * H, 8), '#8a6a4c', mul(M, xf(0, hubY, hubZ - 0.02 * H, Math.PI / 2)));
    for (let i = 0; i < 4; i++) {
      const S = mul(M, xf(0, hubY, hubZ, 0, 0, (i * Math.PI) / 2 + Math.PI / 5));
      b.add(rbox(0.02 * H, 0.42 * H, 0.014 * H, 0.004 * H), '#8a6a4c', mul(S, xf(0, 0.21 * H, 0)));
      b.add(rbox(0.09 * H, 0.3 * H, 0.008 * H, 0.004 * H), '#fbf1dc', mul(S, xf(0.05 * H, 0.26 * H, 0)), { shade: [0.9, 1.05] });
    }
  },

  // A round platform under a striped tent roof, with painted horses going round a middle post.
  carousel: (b, g, M, H, color, accent) => {
    const R = 0.46 * H;
    b.add(cyl(R, R * 1.04, 0.06 * H, 24), STONE, mul(M, xf(0, 0.03 * H, 0)), { shade: [0.84, 1.05] });
    b.add(cyl(R * 0.94, R * 0.94, 0.03 * H, 24), accent, mul(M, xf(0, 0.075 * H, 0)));
    b.add(cyl(0.05 * H, 0.06 * H, 0.6 * H, 12), '#fbf1dc', mul(M, xf(0, 0.39 * H, 0)), { shade: [0.86, 1.06] });
    const n = 6;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const x = Math.cos(a) * R * 0.68;
      const z = Math.sin(a) * R * 0.68;
      const lift = (i % 2) * 0.05 * H;
      b.add(cyl(0.008 * H, 0.008 * H, 0.56 * H, 5), '#f3d38a', mul(M, xf(x, 0.37 * H, z)));
      // A small horse: body, neck, head, legs, facing along the circle.
      const P = mul(M, xf(x, 0.2 * H + lift, z, 0, -a, 0));
      const coat = i % 2 === 0 ? '#fbf1dc' : shadeHex(color, 1.1);
      b.add(ball(1, 1), coat, mul(P, xf(0, 0, 0, 0, 0, 0, 0.035 * H, 0.04 * H, 0.075 * H)), { shade: [0.86, 1.08] });
      b.add(ball(1, 1), coat, mul(P, xf(0, 0.05 * H, 0.06 * H, -0.5, 0, 0, 0.022 * H, 0.045 * H, 0.024 * H)));
      b.add(ball(1, 1), coat, mul(P, xf(0, 0.09 * H, 0.085 * H, 0.4, 0, 0, 0.022 * H, 0.024 * H, 0.04 * H)));
      for (const lz of [-0.045 * H, 0.045 * H]) for (const lx of [-0.018 * H, 0.018 * H]) b.add(cyl(0.008 * H, 0.007 * H, 0.07 * H, 5), coat, mul(P, xf(lx, -0.06 * H, lz)));
      b.add(rbox(0.05 * H, 0.012 * H, 0.05 * H, 0.004 * H), accent, mul(P, xf(0, 0.04 * H, -0.005 * H)));
    }
    // Tent roof in wedges of two colours, a scalloped edge and a ball on top.
    const roofY = 0.66 * H;
    b.add(cyl(R * 1.02, R * 1.02, 0.05 * H, 24), '#fbf1dc', mul(M, xf(0, roofY, 0)), { shade: [0.88, 1.05] });
    for (let i = 0; i < 12; i++) {
      const a0 = (i / 12) * Math.PI * 2;
      const wedge = new THREE.ConeGeometry(R * 1.04, 0.26 * H, 3, 1, false, a0, (Math.PI * 2) / 12);
      b.add(wedge, i % 2 === 0 ? color : '#fbf1dc', mul(M, xf(0, roofY + 0.155 * H, 0)), { shade: [0.86, 1.08] });
      g.add(ball(0.014 * H, 0), LAMP, mul(M, xf(Math.cos(a0) * R * 1.03, roofY - 0.035 * H, Math.sin(a0) * R * 1.03)), { shade: [1, 1] });
    }
    b.add(ball(0.03 * H, 1), '#f3d38a', mul(M, xf(0, roofY + 0.3 * H, 0)));
  },
};

/** Adds one set piece and returns the height it reaches. */
export const addSetPiece = (body: GeoBuilder, glow: GeoBuilder, p: SetPiece): number => {
  const M = xf(p.pos[0], p.pos[1], p.pos[2], 0, ((p.facing ?? 0) * Math.PI) / 180, 0);
  DRAW[p.kind](body, glow, M, p.size, p.color, p.accent ?? shadeHex(p.color, 0.8).getStyle());
  return p.pos[1] + p.size;
};
