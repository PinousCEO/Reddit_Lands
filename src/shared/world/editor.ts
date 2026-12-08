import { getBuiltinAsset, type AssetDef } from '../assets/catalog';
import type { PlacedObject } from './islandGenerator';
import { Terrain, getTile, type TerrainGrid, type TerrainType } from './terrain';

/**
 * Pure editing rules for a tile area (an island today, a personal plot later).
 * Every function returns a new state and never mutates its input, so the
 * client can keep undo history and the server can re-validate the same way.
 */

export type EditState = { grid: TerrainGrid; objects: PlacedObject[] };

/** Tiles next to the area edge always stay sea so the island keeps a coast. */
export const EDIT_MARGIN = 1;
export const MAX_OBJECTS = 800;
const ID_PATTERN = /^[a-z0-9_-]{1,24}$/;

export const quarterTurnsOf = (rot: number): number => ((Math.round(rot / (Math.PI / 2)) % 4) + 4) % 4;

export const footprintOf = (def: AssetDef, quarterTurns: number): [number, number] =>
  quarterTurns % 2 !== 0 ? [def.footprint[1], def.footprint[0]] : [def.footprint[0], def.footprint[1]];

export type Rect = { x0: number; y0: number; w: number; d: number };

/** Tiles covered by a placed object. */
export const rectOf = (o: PlacedObject, def: AssetDef): Rect => {
  const [w, d] = footprintOf(def, quarterTurnsOf(o.rot));
  return { x0: Math.round(o.x - w / 2), y0: Math.round(o.z - d / 2), w, d };
};

/** Min-corner tile for a footprint centered as close as possible to a point. */
export const snapOrigin = (px: number, pz: number, w: number, d: number): [number, number] => [
  Math.round(px - w / 2),
  Math.round(pz - d / 2),
];

const isNature = (def: AssetDef): boolean => def.category === 'nature';

const overlaps = (a: Rect, b: Rect): boolean => a.x0 < b.x0 + b.w && b.x0 < a.x0 + a.w && a.y0 < b.y0 + b.d && b.y0 < a.y0 + a.d;

export type PlaceCheck = { ok: true } | { ok: false; reason: 'bounds' | 'water' | 'needs_water' | 'road' | 'occupied' };

const seaTilesIn = (grid: TerrainGrid, rect: Rect): number => {
  let sea = 0;
  for (let y = rect.y0; y < rect.y0 + rect.d; y++)
    for (let x = rect.x0; x < rect.x0 + rect.w; x++) if (getTile(grid, x, y) === Terrain.Sea) sea++;
  return sea;
};

const minimumSea = (rect: Rect): number => Math.ceil(rect.w * rect.d / 2);

/** Nature underneath a new structure is cleared. Other structures block placement. */
export const canPlace = (state: EditState, def: AssetDef, rect: Rect, ignoreId?: string): PlaceCheck => {
  const { grid } = state;
  if (rect.x0 < EDIT_MARGIN || rect.y0 < EDIT_MARGIN || rect.x0 + rect.w > grid.width - EDIT_MARGIN || rect.y0 + rect.d > grid.height - EDIT_MARGIN) {
    return { ok: false, reason: 'bounds' };
  }
  if (grid.fishingCourt && overlaps(rect, grid.fishingCourt)) return { ok: false, reason: 'occupied' };
  const sea = seaTilesIn(grid, rect);
  if (def.onWater) {
    if (sea < minimumSea(rect)) return { ok: false, reason: 'needs_water' };
  } else if (sea > 0) {
    return { ok: false, reason: 'water' };
  }
  for (const other of state.objects) {
    if (other.id === ignoreId) continue;
    const odef = getBuiltinAsset(other.assetId);
    if (!odef) continue;
    if (isNature(odef) && !isNature(def)) continue;
    if (overlaps(rect, rectOf(other, odef))) return { ok: false, reason: 'occupied' };
  }
  return { ok: true };
};

export type PlaceInput = { id: string; assetId: string; x0: number; y0: number; quarterTurns: number; scale?: number };

const clampScale = (def: AssetDef, scale: number): number => Math.min(def.scaleRange[1], Math.max(def.scaleRange[0], scale));

const toObject = (def: AssetDef, input: PlaceInput): PlacedObject => {
  const qt = ((input.quarterTurns % 4) + 4) % 4;
  const [w, d] = footprintOf(def, qt);
  return {
    id: input.id,
    assetId: input.assetId,
    x: input.x0 + w / 2,
    z: input.y0 + d / 2,
    rot: (qt * Math.PI) / 2,
    scale: clampScale(def, input.scale ?? 1),
  };
};

const placeOnGrid = (state: EditState, obj: PlacedObject, def: AssetDef, previousId?: string): EditState | null => {
  const rect = rectOf(obj, def);
  if (!canPlace(state, def, rect, previousId).ok) return null;
  const kept = state.objects.filter((o) => {
    if (o.id === previousId) return false;
    if (isNature(def)) return true;
    const odef = getBuiltinAsset(o.assetId);
    return !(odef && isNature(odef) && overlaps(rect, rectOf(o, odef)));
  });
  return { grid: state.grid, objects: [...kept, obj] };
};

/** Places an asset; nature props underneath a structure are cleared. Null if not allowed. */
export const placeObject = (state: EditState, input: PlaceInput): EditState | null => {
  const def = getBuiltinAsset(input.assetId);
  if (!def || !ID_PATTERN.test(input.id) || state.objects.length >= MAX_OBJECTS) return null;
  if (state.objects.some((o) => o.id === input.id)) return null;
  return placeOnGrid(state, toObject(def, input), def);
};

export const removeObject = (state: EditState, id: string): EditState => {
  const objects = state.objects.filter((o) => o.id !== id);
  return objects.length === state.objects.length ? state : { grid: state.grid, objects };
};

/** Moves and/or turns an existing object. Null if the target is not allowed. */
export const moveObject = (state: EditState, id: string, x0: number, y0: number, quarterTurns: number): EditState | null => {
  const current = state.objects.find((o) => o.id === id);
  const def = current && getBuiltinAsset(current.assetId);
  if (!current || !def) return null;
  const placement = toObject(def, { id, assetId: current.assetId, x0, y0, quarterTurns, scale: current.scale });
  return placeOnGrid(state, { ...current, ...placement }, def, id);
};

export const rotationRect = (object: PlacedObject, def: AssetDef, turns: number): Rect => {
  const [w, d] = footprintOf(def, turns);
  // Mixed even/odd footprints have two equally near grid lines. Reverse the tie
  // on the return turn so the building comes back to its original tiles.
  const snap = turns % 2 ? Math.round : (n: number) => Math.ceil(n - 0.5);
  return { x0: snap(object.x - w / 2), y0: snap(object.z - d / 2), w, d };
};

/** Quarter-turn in place, keeping the object as close to its center as the grid allows. */
export const rotateObject = (state: EditState, id: string): EditState | null => {
  const current = state.objects.find((o) => o.id === id);
  const def = current && getBuiltinAsset(current.assetId);
  if (!current || !def) return null;
  const qt = (quarterTurnsOf(current.rot) + 1) % 4;
  const { x0, y0 } = rotationRect(current, def, qt);
  return moveObject(state, id, x0, y0, qt);
};

export const scaleObject = (state: EditState, id: string, scale: number): EditState => {
  let changed = false;
  const objects = state.objects.map((o) => {
    if (o.id !== id) return o;
    const def = getBuiltinAsset(o.assetId);
    if (!def) return o;
    const next = Math.round(clampScale(def, scale) * 100) / 100;
    if (next === o.scale) return o;
    changed = true;
    return { ...o, scale: next };
  });
  return changed ? { grid: state.grid, objects } : state;
};

/** Square brush footprint around a tile. size 1 = one tile, 2 = 2x2, 3 = 3x3. */
export const brushTiles = (cx: number, cy: number, size: number): [number, number][] => {
  const out: [number, number][] = [];
  const lo = -Math.floor((size - 1) / 2);
  for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) out.push([cx + lo + dx, cy + lo + dy]);
  return out;
};

/**
 * Paints terrain. Tiles under a structure that could not stand on the new
 * terrain are skipped; nature props on tiles turned to sea or road are cleared.
 * Returns the same state object when nothing changed.
 */
export const paintTiles = (state: EditState, tiles: readonly [number, number][], type: TerrainType): EditState => {
  const { grid } = state;
  const pending = new Set<number>();
  let fillsWater = false;
  for (const [x, y] of tiles) {
    if (x < EDIT_MARGIN || y < EDIT_MARGIN || x >= grid.width - EDIT_MARGIN || y >= grid.height - EDIT_MARGIN) continue;
    if (grid.fishingCourt && overlaps({x0:x,y0:y,w:1,d:1},grid.fishingCourt)) continue;
    const k = y * grid.width + x;
    if (grid.tiles[k] === type) continue;
    pending.add(k);
    if (grid.tiles[k] === Terrain.Sea) fillsWater = true;
  }
  if (!pending.size) return state;
  const clearsNature = type === Terrain.Sea || type === Terrain.Road;
  const natureAt = new Map<number, string[]>();
  const waterAt = new Map<number, Rect[]>();
  if (clearsNature || fillsWater) {
    for (const o of state.objects) {
      const def = getBuiltinAsset(o.assetId);
      if (!def || (!clearsNature && !def.onWater)) continue;
      const r = rectOf(o, def);
      for (let y = r.y0; y < r.y0 + r.d; y++) {
        for (let x = r.x0; x < r.x0 + r.w; x++) {
          const k = y * grid.width + x;
          if (!pending.has(k)) continue;
          if (def.onWater && fillsWater && grid.tiles[k] === Terrain.Sea) {
            const list = waterAt.get(k);
            if (list) list.push(r);
            else waterAt.set(k, [r]);
          } else if (clearsNature && isNature(def)) {
            const list = natureAt.get(k);
            if (list) list.push(o.id);
            else natureAt.set(k, [o.id]);
          } else if (!def.onWater && (type === Terrain.Sea || (type === Terrain.Road && !def.walkable))) {
            pending.delete(k);
          }
        }
      }
    }
  }
  let next: TerrainGrid | null = null;
  const cleared = new Set<string>();
  for (const k of pending) {
    if (waterAt.get(k)?.some(r => seaTilesIn(next ?? grid, r) <= minimumSea(r))) continue;
    if (!next) next = { ...grid, tiles: grid.tiles.slice() };
    next.tiles[k] = type;
    for (const id of natureAt.get(k) ?? []) cleared.add(id);
  }
  if (!next) return state;
  return {
    grid: next,
    objects: cleared.size ? state.objects.filter((o) => !cleared.has(o.id)) : state.objects,
  };
};

/** Total catalog value of everything placed. */
/** Total build price of the objects. Designs made by `creatorId` are free for that player: they were paid for when they were created. */
export const builtValue = (objects: readonly PlacedObject[], creatorId?: string | null): number => {
  let sum = 0;
  for (const o of objects) {
    const def = getBuiltinAsset(o.assetId);
    if (!def || (creatorId && def.creatorId === creatorId)) continue;
    sum += def.cost;
  }
  return sum;
};

/**
 * Coins owed for going from one state to another: the price of everything new in it. Moving or turning a piece costs
 * nothing. Removing things never pays out, and does not pay for something else either: knocking down a cafe (or a
 * village tree) in the same save as building a bakery leaves the bakery at its full price.
 */
export const editCost = (before: readonly PlacedObject[], after: readonly PlacedObject[], creatorId?: string | null): number => {
  const standing = new Set(before.map((o) => `${o.id}\u0000${o.assetId}`));
  return builtValue(after.filter((o) => !standing.has(`${o.id}\u0000${o.assetId}`)), creatorId);
};

const sameObject = (a: PlacedObject, b: PlacedObject): boolean =>
  a.assetId === b.assetId && a.x === b.x && a.z === b.z && a.rot === b.rot && a.scale === b.scale;

/**
 * Server-side check of a submitted edit. Objects that are byte-for-byte the
 * same as before are only re-checked against the terrain; new or changed ones
 * must pass the full placement rules. Returns a list of problems (empty = ok).
 */
export const validateEdit = (before: EditState, after: EditState): string[] => {
  const errors: string[] = [];
  const { grid } = after;
  if (grid.width !== before.grid.width || grid.height !== before.grid.height) return ['grid size changed'];
  const court=before.grid.fishingCourt;
  if(court) for(let y=court.y0;y<court.y0+court.d;y++) for(let x=court.x0;x<court.x0+court.w;x++)
    if(getTile(before.grid,x,y)!==getTile(grid,x,y))return ['the fishing landmark is public waterfront'];
  for (let m = 0; m < EDIT_MARGIN; m++) {
    for (let x = 0; x < grid.width; x++)
      if (getTile(grid, x, m) !== Terrain.Sea || getTile(grid, x, grid.height - 1 - m) !== Terrain.Sea) return ['the edge of the area must stay sea'];
    for (let y = 0; y < grid.height; y++)
      if (getTile(grid, m, y) !== Terrain.Sea || getTile(grid, grid.width - 1 - m, y) !== Terrain.Sea) return ['the edge of the area must stay sea'];
  }
  if (after.objects.length > MAX_OBJECTS) return ['too many objects'];
  const old = new Map(before.objects.map((o) => [o.id, o]));
  const seen = new Set<string>();
  for (const o of after.objects) {
    if (typeof o.id !== 'string' || !ID_PATTERN.test(o.id)) {
      errors.push('invalid object id');
      continue;
    }
    if (seen.has(o.id)) {
      errors.push(`duplicate id ${o.id}`);
      continue;
    }
    seen.add(o.id);
    const def = getBuiltinAsset(o.assetId);
    if (!def) {
      errors.push(`unknown asset for ${o.id}`);
      continue;
    }
    if (![o.x, o.z, o.rot, o.scale].every((n) => typeof n === 'number' && Number.isFinite(n))) {
      errors.push(`invalid numbers for ${o.id}`);
      continue;
    }
    if (o.scale < def.scaleRange[0] - 1e-6 || o.scale > def.scaleRange[1] + 1e-6) {
      errors.push(`scale out of range for ${o.id}`);
      continue;
    }
    const rect = rectOf(o, def);
    const prev = old.get(o.id);
    if (prev && sameObject(prev, o)) {
      const sea = seaTilesIn(grid, rect);
      if (!def.onWater && sea > 0) errors.push(`${o.id} would stand in the sea`);
      if (def.onWater && sea < minimumSea(rect) && sea < seaTilesIn(before.grid, rect)) {
        errors.push(`${o.id} needs water`);
      }
      continue;
    }
    const check = canPlace(after, def, rect, o.id);
    if (!check.ok) errors.push(`${o.id} cannot be placed: ${check.reason}`);
  }
  return errors;
};

/** Longest side of a lot a player may mark for a new creation: as long as the largest piece of land (MAX_CLAIM_SIDE, MAX_DESIGN_SIDE). */
export const MAX_LOT = 12;

const LOT_PROBE: AssetDef = { id: 'lot', name: 'lot', category: 'building', footprint: [1, 1], cost: 0, scaleRange: [1, 1], walkable: false };
const BERTH_PROBE: AssetDef = { ...LOT_PROBE, onWater: true };

export const isWaterLot = (grid: TerrainGrid, rect: Rect): boolean => seaTilesIn(grid, rect) >= minimumSea(rect);

/** The ground a design needs: water designs at least half their tiles in the sea (the rest may be shore), land designs none. */
export const tileNeeds = (def: AssetDef): { sea: number; land: number } => {
  const tiles = def.footprint[0] * def.footprint[1];
  const sea = def.onWater ? minimumSea({ x0: 0, y0: 0, w: def.footprint[0], d: def.footprint[1] }) : 0;
  return { sea, land: tiles - sea };
};

/** Can something be built on this rectangle of tiles? (Trees in the way are fine; they get cleared.) */
export const canUseLot = (state: EditState, rect: Rect): boolean =>
  rect.w >= 1 && rect.d >= 1 && rect.w <= MAX_LOT && rect.d <= MAX_LOT &&
  canPlace(state, isWaterLot(state.grid, rect) ? BERTH_PROBE : LOT_PROBE, rect).ok;

/** Removes trees, bushes and rocks standing on a rectangle (a lot is cleared before something new is built on it). */
export const clearNatureIn = (state: EditState, rect: Rect): EditState => {
  const objects = state.objects.filter((o) => {
    const def = getBuiltinAsset(o.assetId);
    return !(def && isNature(def) && overlaps(rect, rectOf(o, def)));
  });
  return objects.length === state.objects.length ? state : { grid: state.grid, objects };
};
