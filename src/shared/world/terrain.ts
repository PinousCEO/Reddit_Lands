/**
 * Tile terrain data. The grid is the authoritative gameplay structure;
 * rendering turns it into a smooth blended surface (see client/render/terrain).
 */

export const Terrain = {
  Sea: 0,
  Grass: 1,
  Dirt: 2,
  Sand: 3,
  Stone: 4,
  Road: 5,
} as const;

export type TerrainType = (typeof Terrain)[keyof typeof Terrain];

export const TERRAIN_TYPES: readonly TerrainType[] = [
  Terrain.Sea,
  Terrain.Grass,
  Terrain.Dirt,
  Terrain.Sand,
  Terrain.Stone,
  Terrain.Road,
];

export const TERRAIN_NAMES: Record<TerrainType, string> = {
  [Terrain.Sea]: 'sea',
  [Terrain.Grass]: 'grass',
  [Terrain.Dirt]: 'dirt',
  [Terrain.Sand]: 'sand',
  [Terrain.Stone]: 'stone',
  [Terrain.Road]: 'road',
};

/** Nominal surface height of each terrain type in world units (1 tile = 1 unit, sea level = 0). */
export const TERRAIN_HEIGHT: Record<TerrainType, number> = {
  [Terrain.Sea]: -0.62,
  [Terrain.Grass]: 0.24,
  [Terrain.Dirt]: 0.2,
  [Terrain.Sand]: 0.085,
  [Terrain.Stone]: 0.34,
  [Terrain.Road]: 0.19,
};

import type { Rect } from './editor';

export type TerrainGrid = {
  fishingCourt?: Rect;
  width: number;
  height: number;
  /** Row-major, index = y * width + x. */
  tiles: Uint8Array;
};

export const createGrid = (width: number, height: number, fill: TerrainType = Terrain.Sea): TerrainGrid => ({
  width,
  height,
  tiles: new Uint8Array(width * height).fill(fill),
});

export const inBounds = (g: TerrainGrid, x: number, y: number): boolean =>
  x >= 0 && y >= 0 && x < g.width && y < g.height;

/** Out-of-bounds reads are open sea. */
export const getTile = (g: TerrainGrid, x: number, y: number): TerrainType =>
  inBounds(g, x, y) ? (g.tiles[y * g.width + x] as TerrainType) : Terrain.Sea;

export const setTile = (g: TerrainGrid, x: number, y: number, t: TerrainType): void => {
  if (inBounds(g, x, y)) g.tiles[y * g.width + x] = t;
};

export const isLand = (t: TerrainType): boolean => t !== Terrain.Sea;
export const isWalkable = (t: TerrainType): boolean => t !== Terrain.Sea;

/** Compact wire/storage format: one digit per tile, row-major. */
export type EncodedGrid = { w: number; h: number; t: string; fishingCourt?: Rect };

export const encodeGrid = (g: TerrainGrid): EncodedGrid => {
  let t = '';
  for (let i = 0; i < g.tiles.length; i++) t += String(g.tiles[i]);
  return { w: g.width, h: g.height, t, ...(g.fishingCourt && {fishingCourt:g.fishingCourt}) };
};

export const decodeGrid = (e: EncodedGrid): TerrainGrid => {
  if (!Number.isInteger(e.w) || !Number.isInteger(e.h) || e.w <= 0 || e.h <= 0 || e.w > 512 || e.h > 512) {
    throw new Error('decodeGrid: invalid dimensions');
  }
  if (e.t.length !== e.w * e.h) throw new Error('decodeGrid: tile string length mismatch');
  const tiles = new Uint8Array(e.w * e.h);
  for (let i = 0; i < tiles.length; i++) {
    const v = e.t.charCodeAt(i) - 48;
    if (v < 0 || v > 5) throw new Error(`decodeGrid: invalid tile '${e.t[i]}' at ${i}`);
    tiles[i] = v;
  }
  return { width: e.w, height: e.h, tiles, ...(e.fishingCourt && {fishingCourt:e.fishingCourt}) };
};

export const countTiles = (g: TerrainGrid): Record<TerrainType, number> => {
  const out = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } as Record<TerrainType, number>;
  for (let i = 0; i < g.tiles.length; i++) out[g.tiles[i] as TerrainType]++;
  return out;
};
