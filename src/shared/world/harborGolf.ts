import { createRng } from '../core/rng';

/** Local deck coordinates, with the tee at the near end (+z). */
export type GolfPoint = { x: number; z: number };
export type Putt = { angle: number; power: number };
export type Bumper = GolfPoint & { width: number; depth: number };
export type Fairway = {
  name: string;
  tee: GolfPoint;
  cup: GolfPoint;
  bumpers: Bumper[];
  bridge?: { x: number; width: number };
  beds: Bumper[];
  par: number;
};
export const halfWidth = 2.15,
  halfLength = 4.2,
  ballRadius = 0.103,
  cupRadius = 0.24;
export const maxStrokes = 12;
const names = ['Daisy Landing', 'Tide Bridge', 'Camellia Bank', 'Switchback Garden', 'Twin Channels', 'Boardwalk Bend'];

export function golfLevel(level: number): Fairway {
  const rng = createRng('harbor-links-v1/' + level);
  const kind = (level - 1) % names.length;
  const side = rng.chance(.5) ? 1 : -1;
  const tee = { x: side * rng.range(.55, 1.52), z: rng.range(2.85, 3.48) };
  const cup = { x: -side * rng.range(.4, 1.55), z: -rng.range(2.8, 3.44) };
  const beds: Bumper[] = [];
  const bed = (x: number, z: number, width: number, depth: number) => beds.push({ x, z, width, depth });
  let bridge: Fairway['bridge'];
  if (kind === 1 || kind === 5) bridge = { x: rng.range(-.65, .65), width: rng.range(1.38, 1.85) };
  if (kind === 2) bed(side * rng.range(.05, .5), rng.range(-.5, .5), rng.range(1.7, 2.25), .72);
  if (kind === 3) {
    bed(-side * 1.16, .94, rng.range(1.55, 1.9), .49);
    bed(side * 1.16, -.94, rng.range(1.55, 1.9), .49);
  }
  if (kind === 4) bed(rng.range(-.26, .26), rng.range(-.3, .3), .85, rng.range(2.1, 2.8));
  if (kind === 5) bed(side * .83, -1.58, 1.53, .44);
  const bumpers = [...beds];
  if (bridge) {
    const left = bridge.x - bridge.width / 2, right = bridge.x + bridge.width / 2;
    bumpers.push({ x: (-halfWidth + left) / 2, z: 0, width: halfWidth + left, depth: 1.16 },
      { x: (halfWidth + right) / 2, z: 0, width: halfWidth - right, depth: 1.16 });
  }
  return { name: names[kind], tee, cup, par: [2, 3, 3, 4, 3, 4][kind], beds, bumpers, bridge };
}

export type GolfProgress = { level: number; points: number };
export type GolfClear = { points: number; prize?: GolfPrize };
export type GolfResult = { progress: GolfProgress; clear: GolfClear | null };
export const firstTee: GolfProgress = { level: 1, points: 0 };
export type GolfPrize = { at: number; coins: number; ball?: string; color?: string };
export const golfPrizes: GolfPrize[] = [
  { at: 100, coins: 75, ball: 'Coral Stripe', color: '#e88772' },
  { at: 300, coins: 150, ball: 'Sea Glass', color: '#60c8bb' },
  { at: 600, coins: 300, ball: 'Sun Pearl', color: '#efbd57' },
];
export function nextGolfPrize(points: number): GolfPrize {
  return golfPrizes.find(p => p.at > points) ?? { at: 600 + (Math.floor((points - 600) / 500) + 1) * 500, coins: 75 };
}
export function golfPoints(par: number, strokes: number): number {
  if (strokes === 1) return 100;
  return Math.max(25, Math.min(80, 60 + 20 * (par - strokes)));
}
export const validPutt = (p: Putt | null): boolean =>
  !!p &&
  Number.isFinite(p.angle) &&
  Math.abs(p.angle) <= Math.PI &&
  Number.isFinite(p.power) &&
  p.power >= 0.04 &&
  p.power <= 1;

export const stepSeconds = 1 / 100;
const drag = 3.8,
  maximumSpeed = 8.8;
/** The server replays the same fixed steps as the ball on screen. Speed controls both range and cup capture. */
export function rollPutt(hole: Fairway, start: GolfPoint, shot: Putt) {
  let { x, z } = start;
  let vx = Math.sin(shot.angle) * shot.power * maximumSpeed,
    vz = -Math.cos(shot.angle) * shot.power * maximumSpeed;
  const path: GolfPoint[] = [{ x, z }];
  for (let step = 0; step < 300; step++) {
    const speed = Math.hypot(vx, vz);
    if (speed <= drag * stepSeconds) break;
    const slowing = 1 - (drag * stepSeconds) / speed;
    vx *= slowing;
    vz *= slowing;
    x += vx * stepSeconds;
    z += vz * stepSeconds;
    const bx = halfWidth - ballRadius,
      bz = halfLength - ballRadius;
    if (Math.abs(x) > bx) {
      x = Math.sign(x) * bx;
      vx = -vx * 0.77;
    }
    if (Math.abs(z) > bz) {
      z = Math.sign(z) * bz;
      vz = -vz * 0.77;
    }
    for (const edge of hole.bumpers) {
      const dx = x - edge.x,
        dz = z - edge.z;
      const ox = edge.width / 2 + ballRadius - Math.abs(dx),
        oz = edge.depth / 2 + ballRadius - Math.abs(dz);
      if (ox > 0 && oz > 0) {
        if (ox < oz) {
          const side = Math.sign(dx) || 1;
          x += side * ox;
          vx = side * Math.abs(vx) * 0.72;
        } else {
          const side = Math.sign(dz) || 1;
          z += side * oz;
          vz = side * Math.abs(vz) * 0.72;
        }
      }
    }
    if (Math.hypot(x - hole.cup.x, z - hole.cup.z) < cupRadius && speed < 3.65) {
      path.push({ ...hole.cup });
      return { path, sunk: true };
    }
    path.push({ x, z });
  }
  return { path, sunk: false };
}

export function verifiedGolfPoints(level: number, shots: unknown): number | null {
  if (!Array.isArray(shots) || !shots.length || shots.length > maxStrokes) return null;
  const hole = golfLevel(level);
  let ball = hole.tee;
  for (let i = 0; i < shots.length; i++) {
    if (!validPutt(shots[i])) return null;
    const result = rollPutt(hole, ball, shots[i]);
    if (result.sunk) return i === shots.length - 1 ? golfPoints(hole.par, shots.length) : null;
    ball = result.path[result.path.length - 1];
  }
  return null;
}
