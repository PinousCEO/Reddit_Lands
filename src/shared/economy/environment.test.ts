import { describe, expect, it } from 'vitest';
import { registerAssets } from '../assets/catalog';
import { createGrid, encodeGrid, setTile, Terrain } from '../world/terrain';
import { daypartNeeds, islandEnvironment } from './environment';
import { SLICES_PER_DAY } from './sim';
import { appraiseLand, proximity } from './district';

const home = { id: 'h', assetId: 'builtin:cottage', x: 3, z: 6, scale: 1, rot: 0 };
const cafe = { id: 'c', assetId: 'builtin:cafe', x: 10.5, z: 6, scale: 1, rot: 0 };

describe('local geography', () => {
  it('keeps a waterfront destination from inflating commerce or land prices across a disconnected bank', () => {
    const grid = createGrid(18, 18, Terrain.Grass);
    for (let y = 0; y < grid.height; y++) setTile(grid, 8, y, Terrain.Sea);
    const parcel = { x0: 6, y0: 6, w: 1, d: 1 };
    const market = () => ({ ...cafe, environment: islandEnvironment({ grid: encodeGrid(grid), objects: [cafe] }).forObject(cafe),
      attraction: 80, landmark: false, licensed: true, visits: 300 });
    expect(proximity(market(), { x: 6.5, z: 6.5 })).toBe(0);
    expect(appraiseLand(parcel, [market()], 200)).toBe(200);
    setTile(grid, 8, 6, Terrain.Road);
    expect(appraiseLand(parcel, [market()], 200)).toBeGreaterThan(200);
  });
  it('measures reachable routes around occupied ground and across actual land bridges', () => {
    const grid = createGrid(16, 14, Terrain.Grass);
    const sample = () => islandEnvironment({ grid: encodeGrid(grid), objects: [home, cafe] }).forObject(cafe);
    const open = sample();
    for (let y = 0; y < grid.height; y++) setTile(grid, 7, y, Terrain.Sea);
    expect(sample().travel).toEqual([-1]);
    setTile(grid, 7, 11, Terrain.Road);
    expect(sample().travel[0]).toBeGreaterThan(open.travel[0]);
    setTile(grid, 8, 6, Terrain.Road);
    expect(sample().access).toBeGreaterThan(open.access);
  });
  it('lets residents step past benches and trees at a shop front; only walls and water close a door', () => {
    const grid = createGrid(18, 14, Terrain.Grass);
    // Every tile around the cafe (x 9..11, y 5..6).
    const ring: [number, number][] = [];
    for (let x = 8; x <= 12; x++) ring.push([x, 4], [x, 7]);
    for (let y = 5; y <= 6; y++) ring.push([8, y], [12, y]);
    const dressing = ring.map(([x, y], i) => ({ ...home, id: 'd' + i, assetId: i % 2 ? 'builtin:bench' : 'builtin:tree_round', x: x + 0.5, z: y + 0.5 }));
    const sample = (extra: typeof home[] = []) => islandEnvironment({ grid: encodeGrid(grid), objects: [home, cafe, ...extra] }).forObject(cafe);
    const open = sample();
    expect(open.travel[0]).toBeGreaterThan(0);
    expect(sample(dressing).travel).toEqual(open.travel);
    const walls = ring.map(([x, y], i) => ({ ...home, id: 'w' + i, assetId: 'builtin:well', x: x + 0.5, z: y + 0.5 }));
    expect(sample(walls).travel).toEqual(open.travel);
    for (const [x, y] of ring) setTile(grid, x, y, Terrain.Sea);
    expect(sample().travel).toEqual([-1]);
  });
  it('boards a ship lying off the shore from the nearest ground, and not one far out at sea', () => {
    registerAssets([{ id: 'gen:moored', name: 'Resort Ship', category: 'building', footprint: [4, 2], cost: 0, scaleRange: [1, 1], walkable: false, onWater: true }]);
    const grid = createGrid(30, 14, Terrain.Grass);
    for (let y = 0; y < grid.height; y++) for (let x = 10; x < grid.width; x++) setTile(grid, x, y, Terrain.Sea);
    const ship = (x: number) => ({ id: 's', assetId: 'gen:moored', x, z: 6, scale: 1, rot: 0 });
    const sample = (x: number) => islandEnvironment({ grid: encodeGrid(grid), objects: [home, ship(x)] }).forObject(ship(x));
    // Alongside, and three tiles of water away: both are reached from the shore.
    expect(sample(12).travel[0]).toBeGreaterThanOrEqual(0);
    expect(sample(15).travel[0]).toBeGreaterThanOrEqual(0);
    expect(sample(15).access).toBeGreaterThan(0);
    expect(sample(26).travel).toEqual([-1]);
    expect(sample(26).access).toBe(0);
  });
  it('changes scenery for shorelines and planted groves, including around rotated wide buildings', () => {
    const grid = createGrid(20, 18, Terrain.Grass);
    const rotated = { ...cafe, rot: Math.PI / 2 };
    const sample = (objects = [home, rotated]) => islandEnvironment({ grid: encodeGrid(grid), objects }).forObject(rotated);
    expect(sample().scenery).toBe(0);
    const grove = [1, 2, 3].map(i => ({ ...home, id: 'tree' + i, assetId: 'builtin:tree_round', x: 8.5, z: 3.5 + i }));
    expect(sample([home, rotated, ...grove]).affinities.rest).toBeGreaterThan(0);
    for (let y = 0; y < grid.height; y++) for (let x = 12; x < grid.width; x++) setTile(grid, x, y, Terrain.Sea);
    expect(sample().scenery).toBeGreaterThan(0.8);
  });
  it('uses the visible island clock to shift demand for drinks, rest and social outings', () => {
    const at = (hour: number) => daypartNeeds(hour * 2, SLICES_PER_DAY);
    expect(at(9).thirst).toBeGreaterThan(at(2).thirst!);
    expect(at(2).rest).toBeGreaterThan(at(13).rest!);
    expect(at(20).social).toBeGreaterThan(at(8).social!);
    expect(at(9)).toEqual(at(33));
  });
});
