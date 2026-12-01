import * as THREE from 'three';
import type { Figure } from '../../../shared/assets/recipe';
import { GeoBuilder, ball, cyl, mul, rbox, shadeHex, xf } from './builder';

/**
 * A hand-modelled person for statues: rounded limbs in real proportions, with
 * a pose, a hat and something to hold. A generated statue picks these instead
 * of stacking boxes into a robot. One colour (stone or bronze) with small
 * accents, so it reads as a sculpture.
 * Local origin at the feet, facing +z; `h` is the height from sole to crown.
 */

const D = Math.PI / 180;
const capsule = (r: number, len: number): THREE.BufferGeometry => new THREE.CapsuleGeometry(r, Math.max(0.001, len), 5, 12);

/** A limb from `from` to `to` (model space of the figure). */
const limb = (b: GeoBuilder, M: THREE.Matrix4, from: THREE.Vector3, to: THREE.Vector3, r: number, color: THREE.ColorRepresentation): void => {
  const dir = to.clone().sub(from);
  const len = dir.length();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  const m = new THREE.Matrix4().compose(from.clone().add(to).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1));
  b.add(capsule(r, Math.max(0.001, len - r * 2)), color, mul(M, m), { shade: [0.84, 1.08] });
};

export const addFigure = (b: GeoBuilder, f: Figure): number => {
  const h = f.height;
  const M = xf(f.pos[0], f.pos[1], f.pos[2], 0, (f.facing ?? 0) * D, 0);
  const c = f.color;
  const dark = shadeHex(c, 0.86);
  const light = shadeHex(c, 1.07);
  const accent = f.accent ?? shadeHex(c, 1.18);
  const v = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x * h, y * h, z * h);

  // Shoes and legs, a relaxed stance with the weight on one leg.
  for (const s of [-1, 1]) {
    b.add(rbox(0.075 * h, 0.04 * h, 0.14 * h, 0.018 * h), dark, mul(M, xf(s * 0.06 * h, 0.02 * h, 0.02 * h, 0, s * 0.18, 0)));
    limb(b, M, v(s * 0.06, 0.05, 0), v(s * 0.055, 0.27, 0.005 * s), 0.043 * h, c);
    limb(b, M, v(s * 0.055, 0.27, 0.005 * s), v(s * 0.05, 0.5, 0), 0.05 * h, c);
  }
  // Coat: hips flaring a little, a torso that widens to the shoulders.
  b.add(cyl(0.105 * h, 0.125 * h, 0.14 * h, 14), c, mul(M, xf(0, 0.47 * h, 0, 0, 0, 0, 1, 1, 0.78)), { shade: [0.86, 1.04] });
  b.add(cyl(0.125 * h, 0.1 * h, 0.27 * h, 14), c, mul(M, xf(0, 0.665 * h, 0, 0, 0, 0, 1, 1, 0.74)), { shade: [0.88, 1.08] });
  b.add(ball(0.085 * h, 2), c, mul(M, xf(0, 0.79 * h, 0, 0, 0, 0, 1.55, 0.62, 0.92)));
  if (f.cloak) {
    // A long cloak falling from the shoulders behind.
    b.add(new THREE.ConeGeometry(0.2 * h, 0.66 * h, 12, 1, true, Math.PI * 0.5, Math.PI), dark, mul(M, xf(0, 0.47 * h, -0.02 * h)), { shade: [0.8, 1.05] });
  } else {
    // Coat tails.
    b.add(rbox(0.19 * h, 0.2 * h, 0.03 * h, 0.012 * h), dark, mul(M, xf(0, 0.4 * h, -0.075 * h, 0.12)));
  }
  b.add(rbox(0.05 * h, 0.035 * h, 0.02 * h, 0.008 * h), accent, mul(M, xf(0, 0.76 * h, 0.085 * h)));

  // Arms: the pose decides where the hands are.
  const shoulderL = v(-0.135, 0.785, 0);
  const shoulderR = v(0.135, 0.785, 0);
  let elbowL = v(-0.165, 0.63, 0.01);
  let handL = v(-0.16, 0.48, 0.04);
  let elbowR = v(0.165, 0.63, 0.01);
  let handR = v(0.16, 0.48, 0.04);
  if (f.pose === 'wave') {
    elbowR = v(0.24, 0.82, 0.02);
    handR = v(0.25, 1.0, 0.03);
  } else if (f.pose === 'point') {
    elbowR = v(0.2, 0.77, 0.12);
    handR = v(0.22, 0.8, 0.3);
  } else if (f.pose === 'hips') {
    elbowL = v(-0.22, 0.63, -0.02);
    handL = v(-0.13, 0.54, 0.05);
    elbowR = v(0.22, 0.63, -0.02);
    handR = v(0.13, 0.54, 0.05);
  }
  // Holding something brings the right hand forward (unless it is already raised).
  const holding = f.hold && f.hold !== 'none';
  if (holding && f.pose !== 'wave' && f.pose !== 'point') {
    if (f.hold === 'book') {
      elbowR = v(0.17, 0.62, 0.06);
      handR = v(0.1, 0.62, 0.16);
    } else if (f.hold === 'torch' || f.hold === 'flag' || f.hold === 'sword') {
      elbowR = v(0.2, 0.68, 0.1);
      handR = v(0.21, 0.76, 0.18);
    } else {
      handR = v(0.19, 0.47, 0.08);
    }
  }
  for (const [s, e, hand] of [
    [shoulderL, elbowL, handL],
    [shoulderR, elbowR, handR],
  ] as const) {
    limb(b, M, s, e, 0.038 * h, c);
    limb(b, M, e, hand, 0.033 * h, c);
    b.add(ball(0.036 * h, 1), light, mul(M, xf(hand.x, hand.y, hand.z)));
  }

  // Neck and head, with a hint of a nose and hair so it has a face to turn.
  b.add(cyl(0.035 * h, 0.04 * h, 0.05 * h, 8), c, mul(M, xf(0, 0.835 * h, 0)));
  b.add(ball(0.078 * h, 2), light, mul(M, xf(0, 0.925 * h, 0, 0, 0, 0, 0.92, 1.05, 0.95)), { shade: [0.9, 1.06] });
  b.add(ball(0.016 * h, 1), light, mul(M, xf(0, 0.915 * h, 0.075 * h)));
  b.add(ball(0.08 * h, 1), dark, mul(M, xf(0, 0.945 * h, -0.02 * h, 0, 0, 0, 0.95, 0.9, 0.9)));
  let top = 1.01 * h;
  switch (f.hat) {
    case 'top':
      b.add(cyl(0.12 * h, 0.12 * h, 0.014 * h, 16), dark, mul(M, xf(0, 0.995 * h, 0)));
      b.add(cyl(0.078 * h, 0.07 * h, 0.14 * h, 14), dark, mul(M, xf(0, 1.07 * h, 0)));
      b.add(cyl(0.073 * h, 0.073 * h, 0.022 * h, 14), accent, mul(M, xf(0, 1.015 * h, 0)));
      top = 1.14 * h;
      break;
    case 'crown':
      b.add(cyl(0.07 * h, 0.066 * h, 0.05 * h, 12, true), accent, mul(M, xf(0, 1.02 * h, 0)));
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        b.add(new THREE.ConeGeometry(0.016 * h, 0.05 * h, 5), accent, mul(M, xf(Math.cos(a) * 0.066 * h, 1.065 * h, Math.sin(a) * 0.066 * h)));
      }
      top = 1.09 * h;
      break;
    case 'helmet':
      b.add(ball(0.086 * h, 2), dark, mul(M, xf(0, 0.95 * h, -0.005 * h, 0, 0, 0, 1, 0.9, 1.02)));
      b.add(rbox(0.014 * h, 0.1 * h, 0.14 * h, 0.006 * h), accent, mul(M, xf(0, 1.03 * h, -0.01 * h)));
      top = 1.08 * h;
      break;
    case 'cap':
      b.add(ball(0.082 * h, 2), dark, mul(M, xf(0, 0.965 * h, 0, 0, 0, 0, 1, 0.62, 1)));
      b.add(rbox(0.1 * h, 0.012 * h, 0.07 * h, 0.005 * h), dark, mul(M, xf(0, 0.965 * h, 0.085 * h, 0.2)));
      top = 1.03 * h;
      break;
    default:
      break;
  }

  // What the right hand holds.
  const hx = handR.x;
  const hy = handR.y;
  const hz = handR.z;
  switch (f.hold) {
    case 'cane':
      b.add(cyl(0.011 * h, 0.011 * h, hy, 6), dark, mul(M, xf(hx + 0.01 * h, hy / 2, hz + 0.03 * h, 0.05)));
      b.add(ball(0.024 * h, 1), accent, mul(M, xf(hx, hy + 0.012 * h, hz + 0.02 * h)));
      break;
    case 'sword':
      b.add(rbox(0.022 * h, 0.5 * h, 0.01 * h, 0.004 * h), light, mul(M, xf(hx, hy + 0.27 * h, hz)));
      b.add(rbox(0.11 * h, 0.018 * h, 0.022 * h, 0.006 * h), accent, mul(M, xf(hx, hy + 0.03 * h, hz)));
      top = Math.max(top, hy + 0.52 * h);
      break;
    case 'book':
      b.add(rbox(0.11 * h, 0.02 * h, 0.15 * h, 0.006 * h), accent, mul(M, xf(hx - 0.04 * h, hy + 0.03 * h, hz + 0.03 * h, -0.5)));
      b.add(rbox(0.1 * h, 0.012 * h, 0.14 * h, 0.004 * h), '#fff6e6', mul(M, xf(hx - 0.04 * h, hy + 0.043 * h, hz + 0.036 * h, -0.5)));
      break;
    case 'flag':
      b.add(cyl(0.01 * h, 0.01 * h, 0.72 * h, 6), dark, mul(M, xf(hx, hy + 0.3 * h, hz)));
      b.add(rbox(0.26 * h, 0.16 * h, 0.012 * h, 0.004 * h), accent, mul(M, xf(hx + 0.13 * h, hy + 0.57 * h, hz)), { sway: () => 0.7 });
      top = Math.max(top, hy + 0.68 * h);
      break;
    case 'torch':
      b.add(cyl(0.02 * h, 0.012 * h, 0.2 * h, 7), dark, mul(M, xf(hx, hy + 0.08 * h, hz)));
      b.add(ball(0.04 * h, 1), accent, mul(M, xf(hx, hy + 0.21 * h, hz, 0, 0, 0, 0.9, 1.4, 0.9)));
      top = Math.max(top, hy + 0.28 * h);
      break;
    default:
      break;
  }
  return f.pos[1] + top;
};
