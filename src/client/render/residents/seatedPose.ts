import * as THREE from 'three';

/**
 * The tabletop citizens are exported with a seated morph that only slides the shoes forward.
 * For a figure that really sits, bend each leg at the hip and the knee instead.
 * Model units: soles at y = 0, facing +Z. The joints sit inside the shorts, so the thighs stay hidden.
 */
export const SEAT = { hip: 0.14, knee: 0.07, depth: -0.002, butt: 0.1 } as const;
const THIGH = Math.PI / 2;
/** The resting shins hang a little forward of the knee. */
const SHIN = 0.12;
/** A swing target: the left shin forward and the right shin back, blended with a signed weight. */
const SWING = [0.38, -0.3] as const;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** Rotate a (y, z) pair forward by angle: a vector pointing down swings towards +Z. */
const turn = (dy: number, dz: number, angle: number): [number, number] => [
  dy * Math.cos(angle) + dz * Math.sin(angle),
  -dy * Math.sin(angle) + dz * Math.cos(angle),
];

/**
 * Replace the last morph target ("Seated") with a hip and knee bend, and insert a leg swing target
 * in front of it. Legs are the vertices the original seated morph moved.
 */
export function bendSeated(geometry: THREE.BufferGeometry) {
  const targets = geometry.morphAttributes.position;
  if (!targets?.length || geometry.userData.seatedBend) return;
  const original = targets[targets.length - 1];
  const base = geometry.getAttribute('position'),
    normal = geometry.getAttribute('normal');
  const count = base.count;
  const seatPos = new Float32Array(count * 3),
    seatNor = new Float32Array(count * 3);
  const swingPos = new Float32Array(count * 3),
    swingNor = new Float32Array(count * 3);
  const length = SEAT.hip - SEAT.knee;
  const [kneeY, kneeZ] = turn(-length, 0, THIGH);
  function pose(y: number, z: number, ny: number, nz: number, shin: number) {
    const [ty, tz] = turn(y - SEAT.hip, z - SEAT.depth, THIGH);
    const [sy, sz] = turn(y - SEAT.knee, z - SEAT.depth, shin);
    // 1 on the thigh, 0 on the shin, with a short blend that rounds the knee.
    const w = smooth(SEAT.knee - 0.012, SEAT.knee + 0.012, y);
    const py = (SEAT.hip + kneeY + sy) * (1 - w) + (SEAT.hip + ty) * w;
    const pz = (SEAT.depth + kneeZ + sz) * (1 - w) + (SEAT.depth + tz) * w;
    const [qy, qz] = turn(ny, nz, shin + (THIGH - shin) * w);
    return [py, pz, qy, qz];
  }
  for (let i = 0; i < count; i++) {
    if (Math.abs(original.getY(i)) + Math.abs(original.getZ(i)) < 1e-7) continue;
    const y = base.getY(i),
      z = base.getZ(i),
      ny = normal.getY(i),
      nz = normal.getZ(i);
    const [py, pz, qy, qz] = pose(y, z, ny, nz, SHIN);
    seatPos[3 * i + 1] = py - y;
    seatPos[3 * i + 2] = pz - z;
    seatNor[3 * i + 1] = qy - ny;
    seatNor[3 * i + 2] = qz - nz;
    const kick = base.getX(i) > 0 ? SWING[0] : SWING[1];
    const [sy, sz, sny, snz] = pose(y, z, ny, nz, SHIN + kick);
    swingPos[3 * i + 1] = sy - py;
    swingPos[3 * i + 2] = sz - pz;
    swingNor[3 * i + 1] = sny - qy;
    swingNor[3 * i + 2] = snz - qz;
  }
  const zero = () => new THREE.BufferAttribute(new Float32Array(count * 3), 3);
  const kept = targets.slice(0, -1);
  geometry.morphAttributes.position = [...kept, new THREE.BufferAttribute(swingPos, 3), new THREE.BufferAttribute(seatPos, 3)];
  geometry.morphAttributes.normal = [...kept.map(zero), new THREE.BufferAttribute(swingNor, 3), new THREE.BufferAttribute(seatNor, 3)];
  geometry.morphTargetsRelative = true;
  geometry.userData.seatedBend = true;
}
