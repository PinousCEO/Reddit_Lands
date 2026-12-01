import { describe, expect, it } from 'vitest';
import { getBuiltinAsset } from '../assets/catalog';
import { createRng, hashString } from '../core/rng';
import { generateIsland } from './islandGenerator';
import { islandNameFor } from './islandNames';
import { Terrain, countTiles, createGrid, decodeGrid, encodeGrid, getTile, setTile } from './terrain';

describe('rng', () => {
  it('is deterministic per seed and differs across seeds', () => {
    const a = createRng(42);
    const b = createRng(42);
    const c = createRng(43);
    const seqA = Array.from({ length: 20 }, () => a.next());
    const seqB = Array.from({ length: 20 }, () => b.next());
    const seqC = Array.from({ length: 20 }, () => c.next());
    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
  });

  it('stays in range', () => {
    const r = createRng('range');
    for (let i = 0; i < 2000; i++) {
      const f = r.next();
      expect(f).toBeGreaterThanOrEqual(0);
      expect(f).toBeLessThan(1);
      const n = r.int(3, 7);
      expect(n).toBeGreaterThanOrEqual(3);
      expect(n).toBeLessThanOrEqual(7);
    }
  });

  it('hashes strings stably', () => {
    expect(hashString('t3_abc')).toBe(hashString('t3_abc'));
    expect(hashString('t3_abc')).not.toBe(hashString('t3_abd'));
  });
});

describe('terrain grid', () => {
  it('round-trips through the wire encoding', () => {
    const g = createGrid(5, 4);
    setTile(g, 1, 1, Terrain.Grass);
    setTile(g, 4, 3, Terrain.Road);
    const decoded = decodeGrid(encodeGrid(g));
    expect(decoded.width).toBe(5);
    expect(decoded.height).toBe(4);
    expect(Array.from(decoded.tiles)).toEqual(Array.from(g.tiles));
  });

  it('treats out-of-bounds as sea and ignores out-of-bounds writes', () => {
    const g = createGrid(3, 3, Terrain.Grass);
    expect(getTile(g, -1, 0)).toBe(Terrain.Sea);
    expect(getTile(g, 3, 3)).toBe(Terrain.Sea);
    setTile(g, 9, 9, Terrain.Road);
    expect(countTiles(g)[Terrain.Grass]).toBe(9);
  });

  it('rejects corrupt encodings', () => {
    expect(() => decodeGrid({ w: 2, h: 2, t: '012' })).toThrow();
    expect(() => decodeGrid({ w: 2, h: 2, t: '0129' })).toThrow();
    expect(() => decodeGrid({ w: 0, h: 2, t: '' })).toThrow();
    expect(() => decodeGrid({ w: 100000, h: 100000, t: '' })).toThrow();
  });
});

describe('island generator', () => {
  const seeds = ['t3_alpha', 't3_beta', 'dev-island', 't3_1xyz9', 12345];

  it('is deterministic', () => {
    const a = generateIsland({ seed: 't3_same', preset: 'showcase' });
    const b = generateIsland({ seed: 't3_same', preset: 'showcase' });
    expect(encodeGrid(a.grid)).toEqual(encodeGrid(b.grid));
    expect(a.objects).toEqual(b.objects);
  });

  it.each(seeds)('produces a sea-bordered island with usable land (seed %s)', (seed) => {
    const { grid } = generateIsland({ seed, preset: 'pristine' });
    const counts = countTiles(grid);
    const land = grid.tiles.length - counts[Terrain.Sea];
    expect(land).toBeGreaterThan(grid.tiles.length * 0.15);
    expect(land).toBeLessThan(grid.tiles.length * 0.6);
    for (let i = 0; i < grid.width; i++) {
      expect(getTile(grid, i, 0)).toBe(Terrain.Sea);
      expect(getTile(grid, i, grid.height - 1)).toBe(Terrain.Sea);
      expect(getTile(grid, 0, i)).toBe(Terrain.Sea);
      expect(getTile(grid, grid.width - 1, i)).toBe(Terrain.Sea);
    }
  });

  it.each(seeds)('places only known assets on valid ground (seed %s)', (seed) => {
    const { grid, objects } = generateIsland({ seed, preset: 'showcase' });
    const ids = new Set<string>();
    expect(objects.length).toBeGreaterThan(20);
    for (const o of objects) {
      expect(ids.has(o.id)).toBe(false);
      ids.add(o.id);
      const def = getBuiltinAsset(o.assetId);
      expect(def, o.assetId).toBeDefined();
      if (!def) continue;
      expect(o.scale).toBeGreaterThan(0.5);
      const tile = getTile(grid, Math.floor(o.x), Math.floor(o.z));
      // Land objects never stand in the sea; buildings never sit on roads.
      if (!def.onWater) expect(tile, `${o.assetId} at ${o.x},${o.z}`).not.toBe(Terrain.Sea);
      if (def.blueprint) expect(tile).not.toBe(Terrain.Road);
    }
  });

  it('showcase preset founds a hamlet with roads; pristine does not', () => {
    const show = generateIsland({ seed: 'hamlet', preset: 'showcase' });
    const bare = generateIsland({ seed: 'hamlet', preset: 'pristine' });
    expect(countTiles(show.grid)[Terrain.Road]).toBeGreaterThan(20);
    expect(countTiles(bare.grid)[Terrain.Road]).toBe(0);
    expect(show.objects.some((o) => o.assetId === 'builtin:cafe')).toBe(true);
    expect(bare.objects.every((o) => getBuiltinAsset(o.assetId)?.category === 'nature')).toBe(true);
  });

  it('never overlaps two building footprints', () => {
    for (const seed of seeds) {
      const { grid, objects } = generateIsland({ seed, preset: 'showcase' });
      const taken = new Set<number>();
      for (const o of objects) {
        const def = getBuiltinAsset(o.assetId);
        if (!def?.blueprint) continue;
        const odd = Math.round(o.rot / (Math.PI / 2)) % 2 !== 0;
        const w = odd ? def.footprint[1] : def.footprint[0];
        const d = odd ? def.footprint[0] : def.footprint[1];
        for (let y = Math.round(o.z - d / 2); y < Math.round(o.z + d / 2); y++) {
          for (let x = Math.round(o.x - w / 2); x < Math.round(o.x + w / 2); x++) {
            const key = y * grid.width + x;
            expect(taken.has(key), `overlap at ${x},${y} seed ${seed}`).toBe(false);
            taken.add(key);
          }
        }
      }
    }
  });

  it('names islands deterministically', () => {
    expect(islandNameFor(7)).toBe(islandNameFor(7));
    expect(islandNameFor(7)).toMatch(/^[A-Z][a-z]+$/);
  });
});
