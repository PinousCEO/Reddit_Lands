import type { AssetDef } from '../assets/catalog';
import { hash2 } from '../core/rng';
import { rectOf } from '../world/editor';
import type { PlacedObject } from '../world/islandGenerator';
import { amenityOf } from './amenity';
import type { ShopEnvironment } from './environment';
import type { VisitMemory } from './residentProfile';

export type Recommendations = Record<number, { shopId: string; slice: number }>;
export const TIP_SLICES = 120;
export function recommendationPreference(tips: Recommendations, resident: number, shop: string, slice: number) {
  const tip = tips[resident];
  if (!tip || tip.shopId !== shop || slice <= tip.slice) return 0;
  return .06 * Math.max(0, 1 - (slice - tip.slice) / TIP_SLICES);
}

export type Meeting = {
  slice: number; siteId: string; x: number; z: number;
  speaker: number; listener: number; shopId?: string;
};
type Corner = { x: number; z: number; homes: Set<number>; shops: Set<string> };
type Square = { id: string; corners: Corner[] };

/** Both neighbours must reach the same clear tile. A different side of a wall is a different meeting place. */
export function meetingSquares(objects: readonly PlacedObject[], assetOf: (id: string) => AssetDef | undefined,
  routes: readonly Int32Array[], width: number,
  shops: readonly { objectId: string; environment?: ShopEnvironment }[]): Square[] {
  const occupied = new Set<number>();
  for (const o of objects) {
    const def = assetOf(o.assetId);
    if (!def || def.walkable) continue;
    const r = rectOf(o, def);
    for (let z = r.y0; z < r.y0 + r.d; z++) for (let x = r.x0; x < r.x0 + r.w; x++) occupied.add(z * width + x);
  }
  const squares: Square[] = [];
  for (const o of objects) {
    const def = assetOf(o.assetId);
    if (!def || def.onWater || !['water', 'art'].includes(amenityOf(def))) continue;
    const r = rectOf(o, def);
    const corners: Corner[] = [];
    const add = (x: number, z: number) => {
      const cell = z * width + x;
      if (x < 0 || x >= width || z < 0 || occupied.has(cell)) return;
      const homes = new Set<number>();
      routes.forEach((route, i) => { if (route[cell] >= 0 && route[cell] <= 15) homes.add(i); });
      if (!homes.size) return;
      const nearby = shops.filter(s => s.objectId !== o.id && (s.environment?.walkTo?.(x, z, [cell]) ?? Infinity) <= 9);
      corners.push({ x, z, homes, shops: new Set(nearby.map(s => s.objectId)) });
    };
    for (let x = r.x0; x < r.x0 + r.w; x++) { add(x, r.y0 + r.d); add(x, r.y0 - 1); }
    for (let z = r.y0; z < r.y0 + r.d; z++) { add(r.x0 + r.w, z); add(r.x0 - 1, z); }
    if (corners.length) squares.push({ id: o.id, corners });
  }
  return squares;
}

/** Only a regular can introduce a shop. An ordinary greeting is possible on a brand-new island. */
export function neighborhoodMeeting(seed: number, slice: number, count: number, squares: readonly Square[],
  homeOf: (id: number) => number, history: VisitMemory, busy: ReadonlySet<number>, tips: Recommendations = {}): Meeting | undefined {
  if (count < 2 || !squares.length) return;
  const square = squares[Math.floor(hash2(6, slice, seed) * squares.length)];
  const corner = square.corners[Math.floor(hash2(11, slice, seed) * square.corners.length)];
  const start = Math.floor(hash2(19, slice, seed) * count);
  const locals: number[] = [];
  const canLearn = (id: number, shop: string) => !history[id]?.includes(shop) && (!tips[id] || slice - tips[id].slice >= TIP_SLICES);
  let regular: number | undefined, favorite: string | undefined, newcomer: number | undefined;
  for (let j = 0; j < count; j++) {
    const id = (start + j) % count;
    if (busy.has(id) || !corner.homes.has(homeOf(id))) continue;
    locals.push(id);
    if (regular === undefined) {
      const visits = history[id] ?? [];
      for (let k = visits.length - 1; k > 0; k--) {
        const shop = visits[k];
        if (corner.shops.has(shop) && visits.indexOf(shop) < k) {
          regular = id;
          favorite = shop;
          newcomer = locals.find(p => p !== id && canLearn(p,shop));
          break;
        }
      }
    } else if (favorite && canLearn(id,favorite)) newcomer = id;
    if (newcomer !== undefined) break;
  }
  if (locals.length < 2) return;
  const speaker = regular ?? locals[0];
  const listener = newcomer ?? locals.find(id => id !== speaker)!;
  return { slice, siteId: square.id, x: corner.x, z: corner.z, speaker, listener,
    ...(newcomer !== undefined && { shopId: favorite }) };
}
