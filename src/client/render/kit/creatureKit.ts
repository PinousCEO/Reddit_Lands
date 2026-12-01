import * as THREE from 'three';
import type { Creature, CreatureKind } from '../../../shared/assets/recipe';
import { GeoBuilder, ball, blob, cyl, mul, shadeHex, xf } from './builder';

/**
 * Hand-modelled animals: one rounded body plan per family (four-legged, bird,
 * fish, dragon), shaped per species by a small table of proportions and
 * features. A generated statue, farm or pet shop picks a species, a pose and
 * colours instead of stacking boxes into something animal-like.
 * Local origin on the ground under the middle of the body, facing +z;
 * `size` is the body length from chest to rump.
 */

const D = Math.PI / 180;
const capsule = (r: number, len: number): THREE.BufferGeometry => new THREE.CapsuleGeometry(r, Math.max(0.001, len), 5, 12);

const limb = (b: GeoBuilder, M: THREE.Matrix4, from: THREE.Vector3, to: THREE.Vector3, r: number, color: THREE.ColorRepresentation): void => {
  const dir = to.clone().sub(from);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  const m = new THREE.Matrix4().compose(from.clone().add(to).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1));
  b.add(capsule(r, Math.max(0.001, dir.length() - r * 2)), color, mul(M, m), { shade: [0.84, 1.08] });
};

/** Proportions of a four-legged animal, all as fractions of the body length. */
type Quad = {
  /** Shoulder height, body girth, leg thickness. */
  leg: number;
  girth: number;
  legR: number;
  /** Neck length and how far it rises (0 = level, 1 = straight up). */
  neck: number;
  rise: number;
  head: number;
  /** Muzzle length. */
  snout: number;
  ears: 'point' | 'round' | 'flop' | 'long' | 'none';
  tail: 'long' | 'short' | 'bushy' | 'curl' | 'none';
  extra?: 'trunk' | 'horns' | 'mane' | 'wool';
};

const QUADS: Record<Exclude<CreatureKind, 'bird' | 'fish' | 'dragon'>, Quad> = {
  cat: { leg: 0.36, girth: 0.42, legR: 0.075, neck: 0.1, rise: 0.6, head: 0.38, snout: 0.08, ears: 'point', tail: 'long' },
  dog: { leg: 0.42, girth: 0.42, legR: 0.08, neck: 0.14, rise: 0.55, head: 0.36, snout: 0.17, ears: 'flop', tail: 'curl' },
  horse: { leg: 0.8, girth: 0.36, legR: 0.055, neck: 0.42, rise: 0.72, head: 0.28, snout: 0.26, ears: 'point', tail: 'bushy', extra: 'mane' },
  cow: { leg: 0.55, girth: 0.44, legR: 0.07, neck: 0.18, rise: 0.3, head: 0.3, snout: 0.2, ears: 'flop', tail: 'long', extra: 'horns' },
  sheep: { leg: 0.4, girth: 0.46, legR: 0.055, neck: 0.12, rise: 0.4, head: 0.24, snout: 0.14, ears: 'flop', tail: 'short', extra: 'wool' },
  pig: { leg: 0.3, girth: 0.46, legR: 0.07, neck: 0.06, rise: 0.2, head: 0.32, snout: 0.14, ears: 'flop', tail: 'curl' },
  elephant: { leg: 0.62, girth: 0.56, legR: 0.11, neck: 0.1, rise: 0.4, head: 0.42, snout: 0.05, ears: 'round', tail: 'short', extra: 'trunk' },
  bear: { leg: 0.42, girth: 0.52, legR: 0.1, neck: 0.1, rise: 0.4, head: 0.36, snout: 0.14, ears: 'round', tail: 'none' },
  rabbit: { leg: 0.22, girth: 0.5, legR: 0.075, neck: 0.06, rise: 0.7, head: 0.4, snout: 0.07, ears: 'long', tail: 'short' },
};

const quadruped = (b: GeoBuilder, M: THREE.Matrix4, c: Creature, q: Quad): number => {
  const L = c.size;
  const col = c.color;
  const dark = shadeHex(col, 0.84);
  const light = shadeHex(col, 1.08);
  const accent = c.accent ?? light;
  const v = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x * L, y * L, z * L);
  const sitting = c.pose === 'sit';
  const hip = q.leg;
  const bodyY = hip + q.girth * 0.42;
  // Sitting: the rump drops and the back slopes up to the chest.
  const tilt = sitting ? -0.5 : 0;
  const rumpY = sitting ? q.girth * 0.42 : bodyY;
  const chestY = sitting ? bodyY + 0.12 : bodyY;

  // Body: an egg, fuller at the chest.
  const bodyM = mul(M, xf(0, ((rumpY + chestY) / 2) * L, 0, tilt, 0, 0, q.girth * 0.66 * L, q.girth * 0.62 * L, 0.58 * L));
  if (q.extra === 'wool') {
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      b.add(blob(0.15 * L, 1, 0.25, i + 2), light, mul(M, xf(Math.cos(a) * q.girth * 0.26 * L, bodyY * L + Math.sin(a) * q.girth * 0.24 * L, (i % 3 - 1) * 0.3 * L)), { shade: [0.8, 1.1] });
    }
    b.add(blob(0.26 * L, 2, 0.2, 9), light, mul(M, xf(0, bodyY * L, 0, 0, 0, 0, q.girth * 1.9, q.girth * 1.8, 2.1)), { shade: [0.8, 1.1] });
  } else {
    b.add(ball(1, 2), col, bodyM, { shade: [0.82, 1.08] });
  }

  // Legs. Sitting: hind legs folded under, front legs straight.
  const half = q.girth * 0.46;
  for (const sx of [-1, 1]) {
    const fx = sx * half * 0.8;
    limb(b, M, v(fx, chestY - q.girth * 0.1, 0.36), v(fx, 0.03, 0.4), q.legR * 1.25 * L, col);
    b.add(ball(q.legR * 1.25 * L, 1), dark, mul(M, xf(fx * L, q.legR * 0.7 * L, 0.42 * L, 0, 0, 0, 1, 0.6, 1.25)));
    if (sitting) {
      b.add(ball(q.girth * 0.4 * L, 1), col, mul(M, xf(sx * half * L, q.girth * 0.36 * L, -0.3 * L, 0, 0, 0, 0.8, 1, 1.2)));
      b.add(ball(q.legR * 1.25 * L, 1), dark, mul(M, xf(sx * half * 1.1 * L, q.legR * 0.7 * L, -0.12 * L, 0, 0, 0, 1, 0.6, 1.5)));
    } else {
      limb(b, M, v(fx, bodyY - q.girth * 0.1, -0.38), v(fx, 0.03, -0.4), q.legR * 1.25 * L, col);
      b.add(ball(q.legR * 1.25 * L, 1), dark, mul(M, xf(fx * L, q.legR * 0.7 * L, -0.38 * L, 0, 0, 0, 1, 0.6, 1.25)));
    }
  }

  // Neck and head.
  const neckFrom = v(0, chestY + q.girth * 0.12, 0.42);
  const headAt = v(0, chestY + q.girth * 0.12 + q.neck * q.rise + q.head * 0.22, 0.5 + q.neck * (1 - q.rise * 0.6) + q.head * 0.12);
  limb(b, M, neckFrom, headAt, q.girth * 0.32 * L, col);
  const hr = q.head * 0.64 * L;
  b.add(ball(hr, 2), col, mul(M, xf(headAt.x, headAt.y, headAt.z, 0, 0, 0, 0.95, 0.92, 1)), { shade: [0.86, 1.08] });
  const muzzle = headAt.clone().add(new THREE.Vector3(0, -hr * 0.22, hr * 0.7 + q.snout * L * 0.5));
  b.add(ball(hr * 0.62, 1), c.kind === 'pig' || c.kind === 'cow' ? accent : light, mul(M, xf(muzzle.x, muzzle.y, muzzle.z, 0, 0, 0, 0.95, 0.8, 0.6 + (q.snout * L) / hr)));
  b.add(ball(hr * 0.13, 1), '#4a3b34', mul(M, xf(muzzle.x, muzzle.y + hr * 0.12, muzzle.z + hr * 0.3 + q.snout * L * 0.5)));
  for (const sx of [-1, 1]) {
    b.add(ball(hr * 0.1, 1), '#3d3432', mul(M, xf(headAt.x + sx * hr * 0.42, headAt.y + hr * 0.18, headAt.z + hr * 0.72)));
    const ex = headAt.x + sx * hr * 0.62;
    const ey = headAt.y + hr * 0.72;
    const ez = headAt.z - hr * 0.1;
    switch (q.ears) {
      case 'point':
        b.add(new THREE.ConeGeometry(hr * 0.34, hr * 0.62, 6), col, mul(M, xf(ex, ey + hr * 0.2, ez, 0, 0, sx * -0.25)));
        break;
      case 'round':
        b.add(ball(hr * (c.kind === 'elephant' ? 0.85 : 0.34), 1), col, mul(M, xf(headAt.x + sx * hr * (c.kind === 'elephant' ? 1.05 : 0.7), headAt.y + (c.kind === 'elephant' ? 0 : hr * 0.7), ez, 0, 0, 0, c.kind === 'elephant' ? 0.3 : 1, 1, c.kind === 'elephant' ? 0.9 : 0.5)));
        break;
      case 'flop':
        b.add(ball(hr * 0.36, 1), dark, mul(M, xf(headAt.x + sx * hr * 0.95, headAt.y + hr * 0.15, ez, 0, 0, sx * 0.5, 0.45, 1.25, 0.8)));
        break;
      case 'long':
        b.add(capsule(hr * 0.2, hr * 1.1), col, mul(M, xf(headAt.x + sx * hr * 0.4, headAt.y + hr * 1.35, ez, -0.15, 0, sx * -0.12)));
        break;
      default:
        break;
    }
  }
  let top = headAt.y + hr * (q.ears === 'long' ? 2.3 : 1.3);

  if (q.extra === 'trunk') {
    limb(b, M, new THREE.Vector3(0, headAt.y - hr * 0.2, headAt.z + hr * 0.8), new THREE.Vector3(0, headAt.y - hr * 1.5, headAt.z + hr * 1.25), hr * 0.26, col);
    limb(b, M, new THREE.Vector3(0, headAt.y - hr * 1.5, headAt.z + hr * 1.25), new THREE.Vector3(0, headAt.y - hr * 2.3, headAt.z + hr * 1.05), hr * 0.2, col);
    for (const sx of [-1, 1]) b.add(new THREE.ConeGeometry(hr * 0.13, hr * 1.1, 6), '#fff6e6', mul(M, xf(sx * hr * 0.5, headAt.y - hr * 0.75, headAt.z + hr * 1.15, 1.25, 0, sx * -0.15)));
  }
  if (q.extra === 'horns') for (const sx of [-1, 1]) b.add(new THREE.ConeGeometry(hr * 0.13, hr * 0.6, 6), '#fff6e6', mul(M, xf(headAt.x + sx * hr * 0.5, headAt.y + hr * 0.95, headAt.z, 0, 0, sx * -0.6)));
  if (q.extra === 'mane') {
    for (let i = 0; i < 5; i++) {
      const t = i / 4;
      const p = neckFrom.clone().lerp(headAt, t);
      b.add(ball(q.girth * 0.2 * L, 1), dark, mul(M, xf(0, p.y + q.girth * 0.24 * L, p.z - q.girth * 0.2 * L, 0, 0, 0, 0.5, 1, 1)), { sway: () => 0.4 });
    }
  }

  // Tail.
  const tailFrom = v(0, rumpY + q.girth * 0.12, -0.52);
  switch (q.tail) {
    case 'long':
      limb(b, M, tailFrom, v(0, rumpY + 0.2, -0.78), q.legR * 0.55 * L, col);
      limb(b, M, v(0, rumpY + 0.2, -0.78), v(0.06, rumpY + 0.46, -0.72), q.legR * 0.5 * L, col);
      top = Math.max(top, (rumpY + 0.5) * L);
      break;
    case 'bushy':
      b.add(ball(q.girth * 0.3 * L, 1), dark, mul(M, xf(0, (rumpY - 0.12) * L, -0.64 * L, 0.4, 0, 0, 0.6, 1.9, 0.7)), { sway: () => 0.5 });
      break;
    case 'curl':
      b.add(new THREE.TorusGeometry(q.legR * 1.3 * L, q.legR * 0.45 * L, 6, 12), col, mul(M, xf(0, (rumpY + q.girth * 0.3) * L, -0.56 * L, 0, Math.PI / 2, 0)));
      break;
    case 'short':
      b.add(ball(q.legR * 1.3 * L, 1), light, mul(M, xf(0, (rumpY + q.girth * 0.12) * L, -0.56 * L)));
      break;
    default:
      break;
  }
  return top;
};

const bird = (b: GeoBuilder, M: THREE.Matrix4, c: Creature): number => {
  const L = c.size;
  const col = c.color;
  const accent = c.accent ?? '#f0a94b';
  for (const sx of [-1, 1]) {
    b.add(cyl(0.02 * L, 0.02 * L, 0.3 * L, 5), accent, mul(M, xf(sx * 0.1 * L, 0.15 * L, 0)));
    b.add(ball(0.05 * L, 1), accent, mul(M, xf(sx * 0.1 * L, 0.02 * L, 0.05 * L, 0, 0, 0, 1, 0.35, 1.8)));
  }
  b.add(ball(0.3 * L, 2), col, mul(M, xf(0, 0.52 * L, -0.04 * L, -0.3, 0, 0, 0.82, 0.85, 1.25)), { shade: [0.84, 1.08] });
  b.add(ball(0.19 * L, 2), col, mul(M, xf(0, 0.86 * L, 0.24 * L)), { shade: [0.88, 1.08] });
  b.add(new THREE.ConeGeometry(0.07 * L, 0.2 * L, 6), accent, mul(M, xf(0, 0.84 * L, 0.48 * L, Math.PI / 2, 0, 0)));
  for (const sx of [-1, 1]) {
    b.add(ball(0.03 * L, 1), '#3d3432', mul(M, xf(sx * 0.1 * L, 0.92 * L, 0.38 * L)));
    b.add(ball(0.24 * L, 1), shadeHex(col, 0.86), mul(M, xf(sx * 0.25 * L, 0.54 * L, -0.08 * L, -0.3, 0, sx * 0.25, 0.22, 0.75, 1.15)), { sway: () => 0.3 });
  }
  b.add(ball(0.16 * L, 1), shadeHex(col, 0.82), mul(M, xf(0, 0.4 * L, -0.42 * L, 0.5, 0, 0, 0.9, 0.3, 1.5)));
  return 1.06 * L;
};

const fish = (b: GeoBuilder, M: THREE.Matrix4, c: Creature): number => {
  const L = c.size;
  const col = c.color;
  const accent = c.accent ?? shadeHex(col, 0.8);
  // A fish statue leaps: it stands on a little curl of water.
  b.add(ball(0.2 * L, 1), '#bfe6ee', mul(M, xf(0, 0.1 * L, 0, 0, 0, 0, 1.2, 0.55, 1.2)));
  const y = 0.62 * L;
  const R = mul(M, xf(0, y, 0, -0.5, 0, 0));
  b.add(ball(0.26 * L, 2), col, mul(R, xf(0, 0, 0, 0, 0, 0, 0.7, 1, 1.9)), { shade: [0.82, 1.1] });
  b.add(ball(0.2 * L, 1), shadeHex(col, 1.12), mul(R, xf(0, -0.08 * L, 0.04 * L, 0, 0, 0, 0.6, 0.6, 1.6)));
  b.add(new THREE.ConeGeometry(0.22 * L, 0.3 * L, 4), accent, mul(R, xf(0, 0, -0.6 * L, -Math.PI / 2, 0, 0, 0.35, 1, 1)));
  b.add(new THREE.ConeGeometry(0.12 * L, 0.22 * L, 4), accent, mul(R, xf(0, 0.26 * L, -0.05 * L, 0.5, 0, 0, 0.3, 1, 1)));
  for (const sx of [-1, 1]) {
    b.add(new THREE.ConeGeometry(0.08 * L, 0.18 * L, 4), accent, mul(R, xf(sx * 0.17 * L, -0.1 * L, 0.12 * L, 0, 0, sx * 1.2, 1, 1, 0.3)));
    b.add(ball(0.035 * L, 1), '#3d3432', mul(R, xf(sx * 0.13 * L, 0.06 * L, 0.34 * L)));
  }
  return 1.1 * L;
};

const dragon = (b: GeoBuilder, M: THREE.Matrix4, c: Creature): number => {
  const L = c.size;
  const col = c.color;
  const accent = c.accent ?? shadeHex(col, 0.78);
  const dark = shadeHex(col, 0.86);
  const v = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x * L, y * L, z * L);
  b.add(ball(1, 2), col, mul(M, xf(0, 0.5 * L, 0, 0.15, 0, 0, 0.3 * L, 0.3 * L, 0.56 * L)), { shade: [0.82, 1.08] });
  b.add(ball(1, 1), shadeHex(col, 1.14), mul(M, xf(0, 0.42 * L, 0.06 * L, 0.15, 0, 0, 0.22 * L, 0.2 * L, 0.46 * L)));
  for (const sx of [-1, 1]) {
    limb(b, M, v(sx * 0.2, 0.42, 0.3), v(sx * 0.24, 0.05, 0.36), 0.07 * L, col);
    limb(b, M, v(sx * 0.22, 0.4, -0.3), v(sx * 0.26, 0.05, -0.26), 0.085 * L, col);
    for (const z of [0.4, -0.22]) b.add(ball(0.09 * L, 1), dark, mul(M, xf(sx * 0.25 * L, 0.05 * L, z * L, 0, 0, 0, 1, 0.6, 1.4)));
    // Wings: a spar and a membrane.
    limb(b, M, v(sx * 0.16, 0.72, 0.1), v(sx * 0.62, 1.28, -0.08), 0.035 * L, dark);
    b.add(new THREE.ConeGeometry(0.42 * L, 0.7 * L, 3), accent, mul(M, xf(sx * 0.46 * L, 0.98 * L, -0.2 * L, 0.2, sx * 0.5, sx * -0.75, 1, 1, 0.08)), { sway: () => 0.35 });
  }
  // Long neck in two bends, a wedge head with horns.
  limb(b, M, v(0, 0.62, 0.42), v(0, 1.0, 0.62), 0.11 * L, col);
  limb(b, M, v(0, 1.0, 0.62), v(0, 1.28, 0.52), 0.095 * L, col);
  b.add(ball(0.15 * L, 2), col, mul(M, xf(0, 1.36 * L, 0.6 * L, 0.2, 0, 0, 0.85, 0.8, 1.35)), { shade: [0.86, 1.08] });
  b.add(ball(0.1 * L, 1), shadeHex(col, 1.1), mul(M, xf(0, 1.3 * L, 0.8 * L, 0.2, 0, 0, 0.8, 0.6, 1.1)));
  for (const sx of [-1, 1]) {
    b.add(new THREE.ConeGeometry(0.035 * L, 0.2 * L, 6), '#fff6e6', mul(M, xf(sx * 0.08 * L, 1.52 * L, 0.5 * L, -0.5, 0, sx * -0.2)));
    b.add(ball(0.025 * L, 1), '#ffd76a', mul(M, xf(sx * 0.09 * L, 1.4 * L, 0.7 * L)));
  }
  // Tail tapering to a point, with a row of plates down the back.
  limb(b, M, v(0, 0.46, -0.5), v(0, 0.24, -0.92), 0.1 * L, col);
  limb(b, M, v(0, 0.24, -0.92), v(0.1, 0.12, -1.25), 0.06 * L, col);
  b.add(new THREE.ConeGeometry(0.07 * L, 0.2 * L, 4), accent, mul(M, xf(0.13 * L, 0.12 * L, -1.38 * L, -Math.PI / 2, 0, 0)));
  for (let i = 0; i < 6; i++) b.add(new THREE.ConeGeometry(0.05 * L, 0.14 * L, 4), accent, mul(M, xf(0, (0.84 - Math.abs(i - 2) * 0.03) * L, (0.3 - i * 0.16) * L, 0, 0, 0, 0.4, 1, 1)));
  return 1.66 * L;
};

/** Adds one animal. Returns the height of its highest point above the recipe's ground. */
export const addCreature = (b: GeoBuilder, c: Creature): number => {
  const M = xf(c.pos[0], c.pos[1], c.pos[2], 0, (c.facing ?? 0) * D, 0);
  if (c.kind === 'bird') return c.pos[1] + bird(b, M, c);
  if (c.kind === 'fish') return c.pos[1] + fish(b, M, c);
  if (c.kind === 'dragon') return c.pos[1] + dragon(b, M, c);
  return c.pos[1] + quadruped(b, M, c, QUADS[c.kind]);
};
