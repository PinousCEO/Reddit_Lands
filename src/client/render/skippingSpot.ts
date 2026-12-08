import type { IslandDTO } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { isHarbor } from '../../shared/economy/coast';
import { rectOf } from '../../shared/world/editor';

import type { FishingSpot } from './fishingSpot';
/** Throw pebbles from the end of a pier. A bare island offers a beach instead. */
export function skippingSpot(island: IslandDTO, pierId?: string): FishingSpot | null {
  const { grid, objects } = island;
  const occupied = new Map<number, string>();
  for (const o of objects) {
    const def = getBuiltinAsset(o.assetId);
    if (!def) continue;
    const r = rectOf(o, def);
    for (let z = r.y0; z < r.y0 + r.d; z++) for (let x = r.x0; x < r.x0 + r.w; x++) occupied.set(z * grid.w + x, o.id);
  }
  const court=grid.fishingCourt;
  if(court && court.y0 < grid.h)for(let z=court.y0;z<court.y0+court.d;z++)for(let x=court.x0;x<court.x0+court.w;x++)occupied.set(z*grid.w+x,'fishing-court');
  const clearWater = (x: number, z: number, openSea = false) => {
    const ix = Math.floor(x),
      iz = Math.floor(z),
      index = iz * grid.w + ix;
    if (ix < 0 || iz < 0 || ix >= grid.w || iz >= grid.h) return openSea;
    return grid.t[index] === '0' && !occupied.has(index);
  };
  const edge = (x: number, z: number, yaw: number, deck: number | null, key: string) => {
    const dx = Math.sin(yaw),
      dz = Math.cos(yaw);
    // Leave enough room for the float and for the fish swimming in to take it.
    if (![1, 1.6, 2.2, 2.9, 3.5].every((d) => clearWater(x + dx * d, z + dz * d))) return null;
    const waterAtLocal = (side: number, forward: number) =>
      clearWater(x + dz * side + dx * forward, z - dx * side + dz * forward, true);
    return { key, x: x - grid.w / 2, z: z - grid.h / 2, yaw, deck, distance: 2.35, waterAtLocal };
  };
  for (const o of objects) {
    if (!isHarbor(o) || (pierId && o.id !== pierId)) continue;
    const def = getBuiltinAsset(o.assetId)!;
    const [w, d] = def.footprint;
    const along = o.rot + (w > d ? Math.PI / 2 : 0);
    const length = Math.max(w, d) * o.scale;
    for (const yaw of [along, along + Math.PI]) {
      const inset = length * 0.43;
      const spot = edge(
        o.x + Math.sin(yaw) * inset,
        o.z + Math.cos(yaw) * inset,
        yaw,
        def.prop === 'pier' ? 0.225 * o.scale : (0.36 * length) / 3.8,
        o.id
      );
      if (spot) return spot;
    }
  }
  if (pierId && !pierId.startsWith('bank-')) return null;
  for (const ground of ['3', '1', '2', '4', '5']) {
    for (let z = grid.h - 2; z > 0; z--)
      for (let x = 1; x < grid.w - 1; x++) {
        if (grid.t[z * grid.w + x] !== ground || occupied.has(z * grid.w + x) || (pierId && pierId!=='bank-'+x+'-'+z)) continue;
        for (const yaw of [0, Math.PI / 2, -Math.PI / 2, Math.PI]) {
          const spot = edge(x + 0.5, z + 0.5, yaw, null, 'bank-' + x + '-' + z);
          if (spot) return spot;
        }
      }
  }
  return null;
}
