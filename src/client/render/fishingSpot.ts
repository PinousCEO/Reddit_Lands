import type { IslandDTO } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { FISHING_LAUNCH } from '../../shared/world/fishing';
import { chooseFishingCourt } from '../../shared/world/fishingCourt';
import { rectOf } from '../../shared/world/editor';

export type FishingSpot = {
  key: string; x: number; z: number; deck: number | null; yaw: number; distance: number;
  waterAtLocal: (side: number, forward: number) => boolean;
};

export const BOAT_DECK = .40;
export const STERN_STATION = -1.52;
export const SEATS_PER_BOAT = 3;

// World coordinates at the middle stern seat. Every hull is entirely beyond the build grid.
export function boatMooring(island: IslandDTO, boat: number) {
  const court = chooseFishingCourt(island);
  const column = boat % 5;
  return {
    x: court.x0 + 2.5 - island.grid.w / 2 + 7.5 + (column % 2 ? 1 : -1) * Math.ceil(column / 2) * 7,
    z: island.grid.h / 2 + 3.8 + Math.floor(boat / 5) * 7 + (column ? 4.5 : 0),
    yaw: 1.72,
  };
}

export function fishingSpot(island: IslandDTO, berth = 0): FishingSpot {
  const seat = berth % SEATS_PER_BOAT;
  const boat = boatMooring(island, Math.floor(berth / SEATS_PER_BOAT));
  const side = [0, -.43, .43][seat], fore = seat ? -.30 : 0;
  const cs = Math.cos(boat.yaw), sn = Math.sin(boat.yaw);
  const x = boat.x + cs * side + sn * fore, z = boat.z - sn * side + cs * fore;
  const yaw = boat.yaw + [0, -.95, .95][seat];
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const grid = island.grid, court = chooseFishingCourt(island);
  const structures = island.objects.flatMap(o => {
    const def = getBuiltinAsset(o.assetId);
    return def ? [rectOf(o, def)] : [];
  });
  function waterAtLocal(lateral: number, forward: number) {
    const wx = x + cos * lateral + sin * forward, wz = z - sin * lateral + cos * forward;
    const dx = wx - boat.x, dz = wz - boat.z;
    const along = sn * dx + cs * dz, across = cs * dx - sn * dz;
    if (along > -3.55 && along < .47 && Math.abs(across) < .81) return false;
    const col = Math.floor(wx + grid.w / 2), row = Math.floor(wz + grid.h / 2);
    if (col >= court.x0 && col < court.x0 + court.w && row >= court.y0 && row < court.y0 + court.d) return false;
    if (col < 0 || row < 0 || col >= grid.w || row >= grid.h) return true;
    return grid.t[row * grid.w + col] === '0' && !structures.some(r =>
      col >= r.x0 && col < r.x0 + r.w && row >= r.y0 && row < r.y0 + r.d);
  }
  return { key: FISHING_LAUNCH, x, z, deck: BOAT_DECK, yaw, distance: 2.35, waterAtLocal };
}
