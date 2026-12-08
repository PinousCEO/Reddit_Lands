import { expect, it } from 'vitest';
import { golfLevel, halfWidth, maxStrokes, rollPutt, verifiedGolfPoints, type GolfPoint, type Putt } from './harborGolf';

it('changes the layout each level and leaves a playable route through every family of greens', () => {
  const layouts = new Set<string>();
  for (let level = 1; level <= 72; level++) {
    const hole = golfLevel(level);
    layouts.add(JSON.stringify(hole));
    const gates = hole.beds.map(bed => {
      const left = bed.x - bed.width / 2;
      const right = bed.x + bed.width / 2;
      return { x: bed.x > 0 ? (left - halfWidth) / 2 : (right + halfWidth) / 2, z: bed.z, depth: bed.depth };
    });
    if (hole.bridge) gates.push({ x: hole.bridge.x, z: 0, depth: 1.16 });
    let ball = hole.tee;
    const shots: Putt[] = [];
    const targets: GolfPoint[] = [];
    for (const gate of gates.sort((a, b) => b.z - a.z)) {
      targets.push({ x: gate.x, z: gate.z + gate.depth / 2 + .3 }, { x: gate.x, z: gate.z - gate.depth / 2 - .3 });
    }
    targets.push(hole.cup);
    for (const target of targets) {
      const distance = Math.hypot(target.x - ball.x, target.z - ball.z);
      const shot = { angle: Math.atan2(target.x - ball.x, ball.z - target.z), power: Math.sqrt(7.6 * distance) / 8.8 + .002 };
      shots.push(shot);
      const roll = rollPutt(hole, ball, shot);
      ball = roll.path[roll.path.length - 1];
      if (roll.sunk) break;
    }
    expect(shots.length).toBeLessThanOrEqual(maxStrokes);
    expect(verifiedGolfPoints(level, shots), 'route through level ' + level).not.toBeNull();
  }
  expect(layouts.size).toBe(72);
});
