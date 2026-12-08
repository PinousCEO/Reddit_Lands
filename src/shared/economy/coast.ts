import type { IslandDTO } from '../api/contracts';
import { getBuiltinAsset } from '../assets/catalog';
import { rectOf, type Rect } from '../world/editor';
import type { PlacedObject } from '../world/islandGenerator';
import type { EncodedGrid } from '../world/terrain';

export const TIDEWATER_POST = 'tidewater-inlet';
export const FREIGHT = { fish: 10, unitPrice: 10, portPercent: 10, growMs: 3000, capacity: 30, tripMs: 18000, range: 30 } as const;
export const LANDED_FISH = 'landed-fish';
export const cargoFee = (gross: number, own: boolean) => own ? 0 : Math.floor(gross * FREIGHT.portPercent / 100);
export type CoastalRoute = { dock: string; operator: string; name: string; path: number[] };
export type Crossing = CoastalRoute & { farmer: string; farmerName?: string; service?: true; start: number; end: number; fee: number; gross: number };
export type Fishery = { id: string; stock: number; grownAt: number; trip?: Crossing; last?: Crossing; delivered: number };
export type CoastView = { at: number; farms: (Fishery & { owner: string; next: CoastalRoute | null })[] };

function adjoining(cell: number, g: EncodedGrid): number[] {
  const x = cell % g.w;
  const cells: number[] = [];
  if (x > 0) cells.push(cell - 1);
  if (x + 1 < g.w) cells.push(cell + 1);
  if (cell >= g.w) cells.push(cell - g.w);
  if (cell + g.w < g.t.length) cells.push(cell + g.w);
  return cells;
}

function footprintCells(g: EncodedGrid, r: Rect): number[] {
  const cells: number[] = [];
  for (let z = r.y0; z < r.y0 + r.d; z++)
    for (let x = r.x0; x < r.x0 + r.w; x++)
      if (z >= 0 && z < g.h && x >= 0 && x < g.w) cells.push(z * g.w + x);
  return cells;
}

export const isHarbor = (o: PlacedObject) => {
  const def = getBuiltinAsset(o.assetId);
  return def?.prop === 'pier' || def?.marine?.kind === 'pier';
};

const touchesShore = (g: EncodedGrid, cells: number[]) =>
  cells.some(c => g.t[c] === '0') && cells.some(c => g.t[c] !== '0' || adjoining(c, g).some(n => g.t[n] !== '0'));

export function isShoreHarbor(island: Pick<IslandDTO, 'grid' | 'objects'>, object: PlacedObject): boolean {
  return !!object.owner && isHarbor(object) && touchesShore(island.grid, footprintCells(island.grid, rectOf(object, getBuiltinAsset(object.assetId)!)));
}

/** Shortest navigable water route. A port needs a shore connection and an operator to receive a cargo. */
export function freightRoutes(island: Pick<IslandDTO, 'grid' | 'objects'>, farm: PlacedObject): CoastalRoute[] {
  const g = island.grid;
  const blocked = new Set<number>();
  const quays: { object: PlacedObject; cells: number[] }[] = [];
  let origins: number[] = [];
  for (const o of island.objects) {
    const def = getBuiltinAsset(o.assetId);
    if (!def?.onWater) continue;
    const cells = footprintCells(g, rectOf(o, def));
    cells.forEach(c => blocked.add(c));
    const edge = [...new Set(cells.flatMap(c => adjoining(c, g)))].filter(c => !cells.includes(c));
    if (o.id === farm.id) origins = edge;
    if (isHarbor(o) && o.owner && touchesShore(g, cells))
      quays.push({ object: o, cells: edge });
  }
  const water = (c: number) => g.t[c] === '0' && !blocked.has(c);
  const queue = origins.filter(water);
  const parents = new Map(queue.map(c => [c, -1]));
  const distance = new Map(queue.map(c => [c, 0]));
  for (let head = 0; head < queue.length; head++) {
    const c = queue[head], d = distance.get(c)!;
    if (d >= FREIGHT.range) continue;
    for (const n of adjoining(c, g)) if (water(n) && !parents.has(n)) {
      parents.set(n, c); distance.set(n, d + 1); queue.push(n);
    }
  }
  const routes: CoastalRoute[] = [];
  for (const { object, cells } of quays) {
    const end = cells.filter(c => parents.has(c)).sort((a,b) => distance.get(a)! - distance.get(b)! || a-b)[0];
    if (end === undefined) continue;
    const path: number[] = [];
    for (let cell = end; cell !== -1; cell = parents.get(cell)!) path.push(cell);
    routes.push({ dock: object.id, operator: object.owner!, name: object.ownerName ?? 'Harbor operator', path: path.reverse() });
  }
  return routes.sort((a,b) => Number(b.operator === farm.owner) - Number(a.operator === farm.owner)
    || a.path.length - b.path.length || a.dock.localeCompare(b.dock));
}

function landmasses(g: EncodedGrid) {
  const village = new Int32Array(g.t.length).fill(-1);
  for (let c = 0; c < g.t.length; c++) {
    if (g.t[c] === '0' || village[c] !== -1) continue;
    const queue = [c]; village[c] = c;
    for (let i = 0; i < queue.length; i++) for (const n of adjoining(queue[i], g)) {
      if (g.t[n] !== '0' && village[n] === -1) { village[n] = c; queue.push(n); }
    }
  }
  return village;
}

export function passengerCrossing(island: Pick<IslandDTO, 'grid' | 'objects' | 'passengerTerminals'>) {
  const terminals = island.passengerTerminals;
  if (!terminals || terminals[0] === terminals[1]) return null;
  const g = island.grid, land = landmasses(g);
  const ports = island.objects.filter(o => isShoreHarbor(island,o)).map(object => {
    const cells = footprintCells(g,rectOf(object,getBuiltinAsset(object.assetId)!));
    const shore = [...cells,...cells.flatMap(c => adjoining(c,g))].find(c => land[c] >= 0)!;
    return { object, shore:land[shore] };
  });
  // Prefer the two regular landings. A surviving alternative on a different shore can take over.
  const priority = (id:string) => id === terminals[0] ? 0 : id === terminals[1] ? 1 : 2;
  ports.sort((a,b) => priority(a.object.id)-priority(b.object.id) || a.object.id.localeCompare(b.object.id));
  for (const origin of ports) {
    const routes = freightRoutes(island,origin.object);
    for (const destination of ports) {
      if (origin.shore === destination.shore) continue;
      const route = routes.find(r => r.dock === destination.object.id);
      if (route && route.path.length > 1) return { west:origin.object,east:destination.object,path:route.path };
    }
  }
  return null;
}

export function routeStillOpen(island: IslandDTO, farm: PlacedObject, trip: Crossing): boolean {
  const g = island.grid, path = new Set(trip.path);
  let berthed = false, source = false;
  for (const o of island.objects) {
    const def = getBuiltinAsset(o.assetId);
    if (!def?.onWater) continue;
    const cells = footprintCells(g, rectOf(o, def));
    if (cells.some(c => path.has(c))) return false;
    if (o.id === farm.id || o.id === trip.dock) {
      const edge = cells.flatMap(c => adjoining(c, g));
      if (o.id === farm.id) source = edge.includes(trip.path[0]);
      if (o.id === trip.dock) berthed = isHarbor(o) && edge.includes(trip.path.at(-1)!)
        && touchesShore(g, cells);
    }
  }
  return source && berthed && trip.path.every(c => g.t[c] === '0');
}

/** The nearest shore receives the sculpture. All homes on that contiguous landmass share its draw. */
export type CoastalAttraction = { since: number; capacity: number; owner?: string };
export function arrivalsAt(waves: readonly CoastalAttraction[] | undefined, at: number): number {
  return waves?.reduce((sum,w) => sum + w.capacity * Math.min(6,Math.max(0,Math.floor((at-w.since)/30000))) / 6,0) ?? 0;
}
export function coastalAttractions(island: Pick<IslandDTO,'grid'|'objects'> & Partial<Pick<IslandDTO,'createdAt'>>, homes: readonly { x: number; z: number }[]): CoastalAttraction[][] {
  const bonus = homes.map((): CoastalAttraction[] => []);
  const art = island.objects.filter(o => getBuiltinAsset(o.assetId)?.coastalUse === 'sculpture');
  if (!art.length || !homes.length) return bonus;
  const g = island.grid;
  const village = landmasses(g);
  const attractions = new Map<number, { since:number; owner?:string }[]>();
  for (const o of art) {
    let edge = footprintCells(g, rectOf(o, getBuiltinAsset(o.assetId)!));
    if (!edge.some(c => g.t[c] === '0')) continue;
    const visited = new Set(edge);
    for (let depth = 0; edge.length && depth <= 8; depth++) {
      const adjacent = edge.filter(c => village[c] >= 0).sort((a,b) => a-b);
      if (adjacent.length) {
        const id = village[adjacent[0]];
        attractions.set(id, [...(attractions.get(id) ?? []), { since:o.coastalSince ?? island.createdAt ?? 0, owner:o.owner }]);
        break;
      }
      edge = [...new Set(edge.flatMap(c => adjoining(c, g)).filter(c => !visited.has(c)))];
      edge.forEach(c => visited.add(c));
    }
  }
  const members = new Map<number, number[]>();
  homes.forEach((home, i) => {
    const id = village[Math.floor(home.z)*g.w + Math.floor(home.x)];
    if (attractions.has(id)) members.set(id, [...(members.get(id) ?? []), i]);
  });
  for (const [id, residents] of members) {
    // One signature attraction draws 18 residents, a second adds 6. Repeated copies cannot grow a town without bound.
    const opened = attractions.get(id)!.sort((a,b) => a.since-b.since).slice(0,2);
    residents.forEach(i => { bonus[i] = opened.map((wave,n) => ({...wave,capacity:(n===0?18:6)/residents.length})); });
  }
  return bonus;
}
export function coastalHomeDraw(island: Pick<IslandDTO,'grid'|'objects'>, homes: readonly { x: number; z: number }[]): number[] {
  return coastalAttractions(island, homes).map(w => arrivalsAt(w,Infinity));
}

