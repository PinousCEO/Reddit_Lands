import type { IslandDTO } from '../../shared/api/contracts';
import { Terrain } from '../../shared/world/terrain';
import { ownerAt } from '../../shared/world/land';

export function golfMooring(width: number) {
  // The outer rails reach 4.73 tiles towards land. Keep every board outside the build grid.
  return { x: -width / 2 - 5.05, z: 1.5 };
}

export function postcardSite({ grid, objects, claims }: IslandDTO) {
  const cx = grid.w / 2, cz = grid.h / 2;
  // The civic lamp already occupies a tile. The postcard rack fits within that same tile.
  let best = Infinity;
  let site: { x: number; z: number; terrace: boolean } | undefined;
  for (const lamp of objects) {
    if (lamp.assetId !== 'builtin:lamp' || lamp.owner || ownerAt(claims ?? [], lamp.x, lamp.z)) continue;
    const col = Math.floor(lamp.x), row = Math.floor(lamp.z);
    if (Number(grid.t[row * grid.w + col]) === Terrain.Sea) continue;
    const dx = lamp.x - cx, dz = lamp.z - cz;
    const onStreet = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([x,z]) =>
      col + x >= 0 && col + x < grid.w && row + z >= 0 && row + z < grid.h &&
      Number(grid.t[(row + z) * grid.w + col + x]) === Terrain.Road);
    const score = Math.hypot(dx, dz) + (onStreet ? 0 : Math.min(cx, cz));
    if (score >= best) continue;
    best = score;
    site = { x: dx, z: dz + 0.19, terrace: false };
  }
  if (site) return site;
  const golf = golfMooring(grid.w);
  // The first tee already has a wooden clubhouse terrace.
  return { x: golf.x - 4.45, z: golf.z - 3.42, terrace: true };
}
