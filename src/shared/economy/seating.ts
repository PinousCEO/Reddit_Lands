import type { AssetDef } from '../assets/catalog';
import { amenityOf, AMENITIES } from './amenity';
import type { Prim } from '../assets/recipe';
import type { PlacedObject } from '../world/islandGenerator';
import { hash2 } from '../core/rng';

type Anchor = { x: number; z: number; height: number; yaw: number };

/** Older Studio designs can model an entire chair as one indexed mesh. Find an actual flat face. */
function meshSeat(parts: readonly Prim[], maxHeight: number): Anchor | null {
  let best: Anchor | null = null;
  let score = -Infinity;
  for (const p of parts) {
    if (!p.vertices || !p.faces || p.sway || p.rot?.[0] || p.rot?.[2]) continue;
    const yaw = ((p.rot?.[1] ?? 0) * Math.PI) / 180;
    for (const face of p.faces) {
      const [a, b, c] = face.map((i) => p.vertices![i]);
      if ((Math.max(a[1], b[1], c[1]) - Math.min(a[1], b[1], c[1])) * p.size[1] > 0.025) continue;
      const height = p.pos[1] + ((a[1] + b[1] + c[1]) * p.size[1]) / 3;
      const area =
        (Math.abs((b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0])) * p.size[0] * p.size[2]) / 2;
      if (height < 0.11 || height > maxHeight || area < 0.012) continue;
      const rank = Math.min(area, 0.12) - Math.abs(height - 0.23);
      if (rank <= score) continue;
      const x = ((a[0] + b[0] + c[0]) * p.size[0]) / 3;
      const z = ((a[2] + b[2] + c[2]) * p.size[2]) / 3;
      best = {
        x: p.pos[0] + Math.cos(yaw) * x + Math.sin(yaw) * z,
        z: p.pos[2] + Math.cos(yaw) * z - Math.sin(yaw) * x,
        height,
        yaw,
      };
      score = rank;
    }
  }
  return best;
}

/** One usable seat per placed piece. Use the cushion, not a pavilion roof or a tabletop. */
export function seatAnchor(asset: AssetDef): Anchor | null {
  if (asset.hidden || asset.onWater || amenityOf(asset) !== 'seating') return null;
  if (asset.prop === 'bench') return { x: 0, z: 0.08, height: 0.235, yaw: 0 };
  if (asset.prop === 'table_set')
    return { x: Math.cos(0.5) * 0.38, z: Math.sin(0.5) * 0.38, height: 0.225, yaw: -Math.PI / 2 - 0.5 };
  const parts = asset.recipe?.parts ?? [];
  const namedSeat = /\b(?:chairs?|benches|bench|stools?|sofas?|seats?)\b|의자|벤치|소파/iu.test(
    asset.name + ' ' + (asset.prompt ?? '')
  );
  const maxHeight = namedSeat ? Math.max(0.38, Math.min(...asset.footprint) * 0.32) : 0.31;
  const surfaces = parts.filter(
    (p) =>
      ['box', 'cylinder', 'sphere', 'blob'].includes(p.shape) &&
      !p.sway &&
      Math.abs(p.rot?.[0] ?? 0) < 15 &&
      Math.abs(p.rot?.[2] ?? 0) < 15 &&
      p.size[0] >= 0.17 &&
      p.size[2] >= 0.12 &&
      p.size[1] <= Math.min(p.size[0], p.size[2]) * 0.8 &&
      p.pos[1] + p.size[1] / 2 >= 0.11 &&
      p.pos[1] + p.size[1] / 2 <= maxHeight
  );
  const cushion = surfaces.sort(
    (a, b) => Math.abs(a.pos[1] + a.size[1] / 2 - 0.23) - Math.abs(b.pos[1] + b.size[1] / 2 - 0.23)
  )[0];
  if (!cushion) return meshSeat(parts, maxHeight);
  const [x, y, z] = cushion.pos;
  const height = y + cushion.size[1] / 2;
  const back = parts.find(
    (p) =>
      p !== cushion &&
      p.pos[1] > height &&
      p.pos[1] - p.size[1] / 2 < height + 0.17 &&
      Math.hypot(p.pos[0] - x, p.pos[2] - z) < 0.4 &&
      Math.hypot(p.pos[0] - x, p.pos[2] - z) > 0.07 &&
      Math.min(p.size[0], p.size[2]) < 0.13 &&
      Math.max(p.size[0], p.size[2]) >= 0.22
  );
  return {
    x,
    z,
    height,
    yaw: back ? Math.atan2(x - back.pos[0], z - back.pos[2]) : ((cushion.rot?.[1] ?? 0) * Math.PI) / 180,
  };
}

export function placedSeat(o: PlacedObject, anchor: Anchor, fit = 1): Anchor {
  const s = o.scale * fit,
    c = Math.cos(o.rot),
    r = Math.sin(o.rot);
  return {
    x: o.x + s * (c * anchor.x + r * anchor.z),
    z: o.z + s * (c * anchor.z - r * anchor.x),
    height: anchor.height * s,
    yaw: o.rot + anchor.yaw,
  };
}

/** Only the cushion tile of an otherwise solid landmark can be approached. */
export function seatCell(o: PlacedObject, asset: AssetDef, width: number): number {
  const anchor = seatAnchor(asset);
  if (!anchor) return -1;
  const at = placedSeat(o, anchor);
  return Math.floor(at.z) * width + Math.floor(at.x);
}

export type SeatRest = { slice: number; resident: number; seatId: string; shopId?: string; x: number; z: number };
type Site = Pick<SeatRest, 'seatId' | 'shopId' | 'x' | 'z'>;
export type Seating = { byHome: Site[][]; longerWalks: Site[][]; byPlace: Map<string, Site[]> };
export type RestMemory = Record<number, { shopId: string; slice: number }>;
export const MEMORY_SLICES = 12 * 60 * 2;

export function restPreference(memory: RestMemory, resident: number, shopId: string, slice: number): number {
  const last = memory[resident];
  if (!last || last.shopId !== shopId || slice <= last.slice) return 0;
  return 0.12 * Math.max(0, 1 - (slice - last.slice) / MEMORY_SLICES);
}

type Venue = {
  objectId: string;
  offers: readonly unknown[];
  environment?: { walkTo?: (x: number, z: number, doors?: readonly number[]) => number };
};
/** Distances are street walks from doors, so a business across unbridged water cannot receive goodwill. */
export function seatingRoutes(
  objects: readonly PlacedObject[],
  assetOf: (id: string) => AssetDef | undefined,
  homeRoutes: readonly Int32Array[],
  width: number,
  venues: readonly Venue[]
): Seating {
  const byHome: Site[][] = homeRoutes.map(() => []);
  const longerWalks: Site[][] = homeRoutes.map(() => []);
  const byPlace = new Map<string, Site[]>();
  for (const o of objects) {
    const asset = assetOf(o.assetId);
    const seat = asset && seatAnchor(asset);
    if (!seat) continue;
    const at = placedSeat(o, seat);
    const cell = Math.floor(at.z) * width + Math.floor(at.x);
    const site: Site = { seatId: o.id, x: o.x, z: o.z };
    let nearest = Infinity;
    for (const venue of venues) {
      if (venue.objectId === o.id) continue;
      const walk = venue.environment?.walkTo?.(at.x, at.z, [cell]) ?? Infinity;
      if (walk > 6) continue;
      const nearby = byPlace.get(venue.objectId) ?? [];
      nearby.push(site);
      byPlace.set(venue.objectId, nearby);
      if (
        venue.offers.length &&
        walk <= AMENITIES.seating.radius &&
        (walk < nearest || (walk === nearest && venue.objectId < (site.shopId ?? '')))
      ) {
        site.shopId = venue.objectId;
        nearest = walk;
      }
    }
    homeRoutes.forEach((distances, i) => {
      if (distances[cell] >= 0) (distances[cell] <= 9 ? byHome : longerWalks)[i].push(site);
    });
  }
  return { byHome, longerWalks, byPlace };
}

/** A stop on a real outing or a short walk from home. One sitter per chair and one chair per person per slice. */
export function neighborhoodRests(
  seed: number,
  slice: number,
  people: number,
  seating: Seating,
  homeOf: (id: number) => number,
  visits: readonly { resident: number; objectId: string; stayedHome?: boolean }[]
): SeatRest[] {
  const rests: SeatRest[] = [];
  const occupied = new Set<string>();
  const out = new Set(visits.map((v) => v.resident));
  const sit = (resident: number, sites: Site[] | undefined) => {
    if (!sites?.length) return;
    const site = sites[Math.floor(hash2(resident, slice, seed + 5479) * sites.length)];
    if (occupied.has(site.seatId)) return;
    occupied.add(site.seatId);
    rests.push({ ...site, resident, slice });
  };
  for (const v of visits)
    if (!v.stayedHome && hash2(v.resident, slice, seed + 139) < 0.55)
      sit(v.resident, seating.byPlace.get(v.objectId));
  const start = Math.floor(hash2(17, slice, seed + 761) * people);
  for (let j = 0; j < Math.ceil(people / 12); j++) {
    const resident = (start + j) % people;
    if (out.has(resident)) continue;
    const home = homeOf(resident);
    const nearby = seating.byHome[home];
    const farther = seating.longerWalks[home];
    const longWalk = farther?.length && (!nearby?.length || hash2(resident, slice, seed + 411) < 0.08);
    sit(resident, longWalk ? farther : nearby);
  }
  return rests;
}
