import type { IslandDTO } from '../api/contracts';
import { blocksWalking, getBuiltinAsset } from '../assets/catalog';
import { communityWeight } from '../assets/purpose';
import type { Need } from '../model/models';
import { rectOf, type Rect } from '../world/editor';
import type { PlacedObject } from '../world/islandGenerator';
import { decodeGrid, Terrain } from '../world/terrain';
import { amenityOf } from './amenity';
import { seatCell } from './seating';
import { islandHour } from '../world/clock';
import { DISTRICT_RULES } from './districtRules';
import { ENVIRONMENT_RULES as rules } from './environmentRules';
import { passengerCrossing, coastalAttractions, type CoastalAttraction } from './coast';

/** How many tiles of water a moored ship may lie from the ground its guests board from. */
const TENDER_REACH = 8;

/** Trip purposes follow the clock on the HUD; accounting days still close at UTC midnight. */
export const daypartNeeds = (slice: number, slicesPerAccountingDay: number): Partial<Record<Need, number>> =>
  rules.dayparts[Math.floor(islandHour(slice * (86_400_000 / slicesPerAccountingDay)) / 6)];

export type ResidentialOrigin = { x: number; z: number; weight: number; owner?: string; coastalDraw?: CoastalAttraction[] };
export type ShopEnvironment = {
  access: number;
  scenery: number;
  affinities: Partial<Record<Need, number>>;
  /** Minimum walk in tiles from each residential origin to an accessible side of the premises. */
  travel: number[];
  /** Transient map queries, never part of a saved island or client response. */
  doors?: number[];
  walkTo?: (x: number, z: number, doors?: readonly number[]) => number;
};

/** Sample the actual saved terrain, lots and streets once per island settlement. */
export const islandEnvironment = (island: Pick<IslandDTO, 'grid' | 'objects' | 'passengerTerminals'>) => {
  const { tiles, width, height } = decodeGrid(island.grid);
  const blocked = Uint8Array.from(tiles, tile => Number(tile === Terrain.Sea));
  const buildings = new Map<number, Rect>();
  const origins: ResidentialOrigin[] = [];
  const homes: Rect[] = [];
  const landscape: { x: number; z: number; water: boolean }[] = [];
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height;
  for (const object of island.objects) {
    const asset = getBuiltinAsset(object.assetId);
    if (!asset) continue;
    const rect = rectOf(object, asset);
    if (blocksWalking(asset)) {
      const seat = seatCell(object, asset, width);
      for (let y = rect.y0; y < rect.y0 + rect.d; y++)
        for (let x = rect.x0; x < rect.x0 + rect.w; x++) if (inside(x, y) && y*width+x !== seat) {
          blocked[y * width + x] = 1;
          buildings.set(y * width + x, rect);
        }
    }
    // Founding homes, and whatever players built for people to live around: homes, schools, clinics, halls.
    const weight = asset.id === 'builtin:cottage' ? rules.residentsPerHomeWeight.cottage : asset.id === 'builtin:townhouse' ? rules.residentsPerHomeWeight.townhouse : communityWeight(asset);
    if (weight) {
      origins.push({ x: object.x, z: object.z, weight, ...(object.owner ? { owner:object.owner } : {}) });
      homes.push(rect);
    }
    const kind = amenityOf(asset);
    if (kind === 'greenery' || kind === 'water') landscape.push({ x: object.x, z: object.z, water: kind === 'water' });
  }
  coastalAttractions(island, origins).forEach((waves,i) => { if (waves.length) origins[i].coastalDraw = waves; });
  const neighbors = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const entrances = (r: Rect) => {
    const cells: number[] = [];
    const add = (x: number, y: number) => {
      if (inside(x, y) && !blocked[y * width + x]) cells.push(y * width + x);
    };
    for (let x = r.x0; x < r.x0 + r.w; x++) {
      add(x, r.y0 - 1);
      add(x, r.y0 + r.d);
    }
    for (let y = r.y0; y < r.y0 + r.d; y++) {
      add(r.x0 - 1, y);
      add(r.x0 + r.w, y);
    }
    return cells;
  };
  const distances = (start: readonly number[], limit = Infinity) => {
    const distance = new Int32Array(tiles.length).fill(-1);
    const queue = new Int32Array(tiles.length);
    let tail = 0;
    for (const cell of start) {
      distance[cell] = 0;
      queue[tail++] = cell;
    }
    for (let head = 0; head < tail; head++) {
      const cell = queue[head];
      if (distance[cell] >= limit) continue;
      for (const [dx, dy] of neighbors) {
        const x = cell % width + dx;
        const y = Math.floor(cell / width) + dy;
        const next = y * width + x;
        if (!inside(x, y) || blocked[next] || distance[next] >= 0) continue;
        distance[next] = distance[cell] + 1;
        queue[tail++] = next;
      }
    }
    return distance;
  };
  const routes = homes.map(home => distances(entrances(home)));
  // On islands where every house was removed, day visitors arrive at the open tile nearest the village centre.
  if (!origins.length) {
    let nearest = -1;
    let best = Infinity;
    for (let i = 0; i < tiles.length; i++) {
      if (blocked[i]) continue;
      const d = Math.hypot(i % width + 0.5 - width / 2, Math.floor(i / width) + 0.5 - height / 2);
      if (d < best) { best = d; nearest = i; }
    }
    if (nearest >= 0) {
      origins.push({ x: nearest % width + 0.5, z: Math.floor(nearest / width) + 0.5, weight: 1 });
      routes.push(distances([nearest]));
    }
  }
  const crossing = passengerCrossing(island);
  if (crossing) {
    const terminals = [crossing.west, crossing.east].map(pier => entrances(rectOf(pier, getBuiltinAsset(pier.assetId)!)));
    const walks = terminals.map(doors => distances(doors));
    for (const route of routes) {
      const boarding = terminals.map(doors => doors.reduce((best, cell) =>
        route[cell] < 0 ? best : Math.min(best, route[cell]), Infinity));
      for (let cell = 0; cell < route.length; cell++) {
        for (const side of [0, 1]) {
          const finalWalk = walks[1 - side][cell];
          if (finalWalk < 0 || !Number.isFinite(boarding[side])) continue;
          const total = boarding[side] + 2 + crossing.path.length + finalWalk;
          if (route[cell] < 0 || total < route[cell]) route[cell] = total;
        }
      }
    }
  }
  // Water traffic reaches connected water around a quay without passing through a headland.
  const harborWaters = (rect: Rect) => {
    const water = new Int16Array(tiles.length).fill(-1);
    const queue: number[] = [];
    for (let z=rect.y0; z<rect.y0+rect.d; z++) for (let x=rect.x0; x<rect.x0+rect.w; x++) {
      const i = z*width+x;
      if (tiles[i] === Terrain.Sea) { water[i]=0; queue.push(i); }
    }
    for (let head=0; head<queue.length; head++) {
      const i=queue[head];
      if (water[i]+1 >= DISTRICT_RULES.radius) continue;
      for (const [dx, dz] of neighbors) {
        const x=i%width+dx, z=Math.floor(i/width)+dz, n=z*width+x;
        if (inside(x,z) && tiles[n] === Terrain.Sea && water[n]<0) {
          water[n]=water[i]+1; queue.push(n);
        }
      }
    }
    return water;
  };
  const forObject = (object: PlacedObject): ShopEnvironment => {
    const asset = getBuiltinAsset(object.assetId);
    if (!asset) throw new Error('Unknown shop asset');
    const r = rectOf(object, asset);
    let doors = entrances(r);
    // A ship lying off the shore is boarded from the nearest ground: guests are rowed out to it.
    for (let reach = 2; asset.onWater && !doors.length && reach <= TENDER_REACH; reach++) {
      doors = entrances({ x0: r.x0 - reach + 1, y0: r.y0 - reach + 1, w: r.w + 2 * reach - 2, d: r.d + 2 * reach - 2 });
    }
    let walks: Int32Array | undefined;
    const walkTo = (x: number, z: number, otherDoors?: readonly number[]) => {
      walks ??= distances(doors, DISTRICT_RULES.radius);
      const cell = Math.floor(z) * width + Math.floor(x);
      const occupied = buildings.get(cell);
      const targets = otherDoors ?? (occupied ? entrances(occupied) : [cell]);
      let best = Infinity;
      for (const target of targets) if (walks[target] >= 0) best = Math.min(best, walks[target]);
      return best;
    };
    const road = doors.some(i => tiles[i] === Terrain.Road);
    const travel = routes.map(route => {
      let best = Infinity;
      for (const i of doors) if (route[i] >= 0) best = Math.min(best, route[i]);
      return best === Infinity ? -1 : best;
    });
    // A continuous waterfront is a stronger view than one painted water tile.
    let water = 0;
    const distanceToLot = (x: number, y: number) => Math.hypot(Math.max(0, r.x0 - x, x - r.x0 - r.w), Math.max(0, r.y0 - y, y - r.y0 - r.d));
    for (let y = Math.max(0, r.y0 - rules.shoreRadius); y < Math.min(height, r.y0 + r.d + rules.shoreRadius); y++)
      for (let x = Math.max(0, r.x0 - rules.shoreRadius); x < Math.min(width, r.x0 + r.w + rules.shoreRadius); x++)
        if (tiles[y * width + x] === Terrain.Sea) water += Math.max(0, 1 - distanceToLot(x + 0.5, y + 0.5) / rules.shoreRadius);
    let greenery = 0;
    for (const spot of landscape) {
      const influence = Math.max(0, 1 - distanceToLot(spot.x, spot.z) / rules.greeneryRadius);
      if (spot.water) water += rules.waterAmenityWeight * influence;
      else greenery += influence;
    }
    const scenery = Math.min(1, Math.min(1, water / rules.fullWaterView) + greenery / rules.fullGreeneryView);
    return {
      scenery, access: doors.length === 0 ? 0 : road ? rules.streetAccess : rules.footpathAccess, travel, walkTo, doors,
      affinities: Object.fromEntries(Object.entries(rules.sceneryByNeed).map(([need, factor]) => [need, factor * scenery])),
    };
  };
  return { origins, forObject, harborWaters, homeRoutes: routes };
};
