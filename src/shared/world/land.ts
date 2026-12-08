import { getBuiltinAsset } from '../assets/catalog';
import { BENCHMARKS } from '../economy/benchmarks';
import { EDIT_MARGIN, rectOf, type EditState, type Rect } from './editor';
import type { PlacedObject } from './islandGenerator';

/**
 * Land ownership. A player buys rectangles of tiles on the island and may
 * only change terrain, build, or create inside land they own. The founding
 * hamlet belongs to nobody and cannot be bought out from under the island.
 */

export type Claim = Rect & { id: string; owner: string; ownerName: string; firstOwner?: string; askingPrice?: number };

/** Coins per tile: a 5 x 5 costs what a new player starts with, or about three days of a small shop. */
export const LAND_PRICE = BENCHMARKS.land.baseCoinsPerTile;
/** Longest side of one purchase. */
export const MAX_CLAIM_SIDE = BENCHMARKS.land.maxClaimSide;
/** Most tiles one player may own on an island, so nobody can fence off everything. */
export const MAX_TILES_PER_PLAYER = BENCHMARKS.land.maxOwned;

export const landPrice = (rect: Rect): number => rect.w * rect.d * LAND_PRICE;

/**
 * What this player pays for this rectangle: the first FREE_TILES tiles on an
 * island are free, whether bought as one piece or several; tiles beyond that
 * cost LAND_PRICE each.
 */
/** Tiles every player gets for nothing on an island (a 5 x 5, in as many pieces as they like). */
export const FREE_TILES = BENCHMARKS.land.freeTiles;

/** Free tiles this player has not used yet. */
export const freeTilesLeft = (claims: readonly Claim[], userId: string): number =>
  Math.max(0, FREE_TILES - claims.reduce((used, c) => used + ((c.firstOwner ?? c.owner) === userId ? c.w * c.d : 0), 0));

export const landPriceFor = (claims: readonly Claim[], userId: string, rect: Rect): number => Math.max(0, rect.w * rect.d - freeTilesLeft(claims, userId)) * LAND_PRICE;

export const overlaps = (a: Rect, b: Rect): boolean => a.x0 < b.x0 + b.w && b.x0 < a.x0 + a.w && a.y0 < b.y0 + b.d && b.y0 < a.y0 + a.d;

export const ownerAt = (claims: readonly Claim[], x: number, y: number): Claim | null => {
  for (const c of claims) if (x >= c.x0 && y >= c.y0 && x < c.x0 + c.w && y < c.y0 + c.d) return c;
  return null;
};

/** Every tile of the rectangle belongs to this player (possibly across several of their claims). */
export const ownsRect = (claims: readonly Claim[], userId: string, rect: Rect): boolean => {
  for (let y = rect.y0; y < rect.y0 + rect.d; y++)
    for (let x = rect.x0; x < rect.x0 + rect.w; x++) if (ownerAt(claims, x, y)?.owner !== userId) return false;
  return true;
};

/** Resolve the operator of a placed building, including saves from before objects recorded their builder.
 * Null identifies a public village object. Undefined means ownership could not be established. */
export const businessOwnerId = (object: PlacedObject, operatorId: string | null | undefined, claims: readonly Claim[]): string | null | undefined => {
  if (object.owner) return object.owner;
  if (operatorId) return operatorId;
  const asset = getBuiltinAsset(object.assetId);
  if (!asset) return undefined;
  if (claims.length) {
    const rect = rectOf(object, asset);
    const plot = claims.find(claim => overlaps(claim, rect));
    if (plot) return ownsRect(claims, plot.owner, rect) ? plot.owner : undefined;
  }
  // The island generator assigns o1, o2, ... to the founding hamlet and uses stock designs.
  return object.assetId.startsWith('builtin:') && /^o[1-9]\d*$/.test(object.id) ? null : undefined;
};

export const canOperateBusiness = (object: PlacedObject, ownerId: string | null | undefined, userId: string | null): boolean => {
  const asset = getBuiltinAsset(object.assetId);
  return userId !== null && ownerId === userId &&
    (asset?.category === 'building' || asset?.category === 'landmark') && !asset.community;
};

/**
 * The land a player still has to get before this rectangle is all theirs:
 * the smallest rectangle around its tiles they do not own. Null when they own it all.
 */
export const missingLand = (claims: readonly Claim[], userId: string, rect: Rect): Rect | null => {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let y = rect.y0; y < rect.y0 + rect.d; y++)
    for (let x = rect.x0; x < rect.x0 + rect.w; x++) {
      if (ownerAt(claims, x, y)?.owner === userId) continue;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  return x1 < x0 ? null : { x0, y0, w: x1 - x0 + 1, d: y1 - y0 + 1 };
};

export const tilesOwnedBy =(claims: readonly Claim[], userId: string): number => claims.reduce((s, c) => s + (c.owner === userId ? c.w * c.d : 0), 0);

export type ClaimCheck = { ok: true; price: number; tiles: number } | { ok: false; reason: 'size' | 'bounds' | 'taken' | 'occupied' | 'limit' | 'owned' };

/**
 * The part of a marked rectangle the player does not own yet, as rectangles (rows of free tiles, joined where
 * they line up). Marking land that runs over one's own is fine: only this part is bought and paid for.
 */
export const newLandIn = (claims: readonly Claim[], userId: string, rect: Rect): Rect[] => {
  const out: Rect[] = [];
  for (let y = rect.y0; y < rect.y0 + rect.d; y++) {
    let start = -1;
    for (let x = rect.x0; x <= rect.x0 + rect.w; x++) {
      const free = x < rect.x0 + rect.w && ownerAt(claims, x, y)?.owner !== userId;
      if (free && start < 0) start = x;
      if (!free && start >= 0) {
        const above = out.find((r) => r.x0 === start && r.w === x - start && r.y0 + r.d === y);
        if (above) above.d++;
        else out.push({ x0: start, y0: y, w: x - start, d: 1 });
        start = -1;
      }
    }
  }
  return out;
};

/** May this player buy this rectangle? Tiles of it they already own are left out of the purchase and of the price. */
export const canClaim = (size: number, objects: readonly PlacedObject[], claims: readonly Claim[], rect: Rect, userId: string, fishingCourt?: Rect): ClaimCheck => {
  if (!Number.isInteger(rect.x0) || !Number.isInteger(rect.y0) || !Number.isInteger(rect.w) || !Number.isInteger(rect.d)) return { ok: false, reason: 'size' };
  if (rect.w < 1 || rect.d < 1 || rect.w > MAX_CLAIM_SIDE || rect.d > MAX_CLAIM_SIDE) return { ok: false, reason: 'size' };
  if (rect.x0 < EDIT_MARGIN || rect.y0 < EDIT_MARGIN || rect.x0 + rect.w > size - EDIT_MARGIN || rect.y0 + rect.d > size - EDIT_MARGIN) return { ok: false, reason: 'bounds' };
  if(fishingCourt && overlaps(rect,fishingCourt)) return { ok:false,reason:'occupied' };
  for (const c of claims) if (c.owner !== userId && overlaps(rect, c)) return { ok: false, reason: 'taken' };
  const pieces = newLandIn(claims, userId, rect);
  const tiles = pieces.reduce((n, p) => n + p.w * p.d, 0);
  if (tiles === 0) return { ok: false, reason: 'owned' };
  // Nobody can buy the ground under a building or landmark that is not theirs (plants do not count).
  for (const o of objects) {
    const def = getBuiltinAsset(o.assetId);
    if (!def || def.category === 'nature' || o.owner === userId) continue;
    const at = rectOf(o, def);
    if (pieces.some((p) => overlaps(p, at))) return { ok: false, reason: 'occupied' };
  }
  if (tilesOwnedBy(claims, userId) + tiles > MAX_TILES_PER_PLAYER) return { ok: false, reason: 'limit' };
  return { ok: true, tiles, price: Math.max(0, tiles - freeTilesLeft(claims, userId)) * LAND_PRICE };
};

const same = (a: PlacedObject, b: PlacedObject): boolean => a.assetId === b.assetId && a.x === b.x && a.z === b.z && a.rot === b.rot && a.scale === b.scale;

/**
 * Checks that an edit stays on the editor's own land: every changed tile, and
 * the footprint of everything added, moved, changed or removed. Returns a list
 * of problems (empty = fine).
 */
export const checkEditOnOwnLand = (before: EditState, after: EditState, claims: readonly Claim[], userId: string): string[] => {
  const errors: string[] = [];
  const w = after.grid.width;
  for (let i = 0; i < after.grid.tiles.length; i++) {
    if (after.grid.tiles[i] === before.grid.tiles[i]) continue;
    if (ownerAt(claims, i % w, (i / w) | 0)?.owner !== userId) {
      errors.push('terrain can only be changed on your own land');
      break;
    }
  }
  const footprintOwned = (o: PlacedObject): boolean => {
    const def = getBuiltinAsset(o.assetId);
    return !!def && ownsRect(claims, userId, rectOf(o, def));
  };
  const old = new Map(before.objects.map((o) => [o.id, o]));
  const kept = new Set<string>();
  for (const o of after.objects) {
    const prev = old.get(o.id);
    if (prev && same(prev, o)) {
      kept.add(o.id);
      continue;
    }
    if (prev) kept.add(o.id);
    if (!footprintOwned(o)) errors.push(`${o.id} must stand on your own land`);
    if (prev && !footprintOwned(prev)) errors.push(`${o.id} is not on your land`);
  }
  for (const o of before.objects) {
    if (kept.has(o.id)) continue;
    if (!footprintOwned(o)) errors.push(`${o.id} is not on your land, so it cannot be removed`);
  }
  return errors.slice(0, 10);
};
