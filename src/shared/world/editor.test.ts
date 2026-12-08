import { describe, expect, it } from 'vitest';
import { getBuiltinAsset } from '../assets/catalog';
import {
  brushTiles,
  builtValue,
  canPlace,
  canUseLot,
  clearNatureIn,
  editCost,
  moveObject,
  paintTiles,
  placeObject,
  rectOf,
  removeObject,
  rotateObject,
  scaleObject,
  validateEdit,
  type EditState,
} from './editor';
import { generateIsland } from './islandGenerator';
import { Terrain, createGrid, getTile, setTile } from './terrain';

/** 12x12 sea with an 8x8 grass block at (2..9, 2..9). */
const meadow = (): EditState => {
  const grid = createGrid(12, 12, Terrain.Sea);
  for (let y = 2; y < 10; y++) for (let x = 2; x < 10; x++) setTile(grid, x, y, Terrain.Grass);
  return { grid, objects: [] };
};

const must = <T>(v: T | null): T => {
  if (v === null) throw new Error('expected a state');
  return v;
};

describe('placement rules', () => {
  it('places a building on land and centers it on its footprint', () => {
    const s = must(placeObject(meadow(), { id: 'a', assetId: 'builtin:cafe', x0: 3, y0: 4, quarterTurns: 0 }));
    expect(s.objects).toHaveLength(1);
    expect(s.objects[0]).toMatchObject({ x: 4.5, z: 5, rot: 0, scale: 1 }); // 3x2 footprint
  });

  it('swaps the footprint when turned a quarter', () => {
    const s = must(placeObject(meadow(), { id: 'a', assetId: 'builtin:cafe', x0: 3, y0: 4, quarterTurns: 1 }));
    const def = getBuiltinAsset('builtin:cafe');
    expect(def && rectOf(s.objects[0], def)).toEqual({ x0: 3, y0: 4, w: 2, d: 3 });
  });

  it('refuses water, the outer margin and overlaps; paved ground is fine', () => {
    const base = meadow();
    expect(placeObject(base, { id: 'a', assetId: 'builtin:cottage', x0: 9, y0: 9, quarterTurns: 0 })).toBeNull(); // half in the sea
    expect(placeObject(base, { id: 'a', assetId: 'builtin:cottage', x0: 0, y0: 0, quarterTurns: 0 })).toBeNull(); // margin
    const road = paintTiles(base, [[4, 4]], Terrain.Road);
    expect(placeObject(road, { id: 'a', assetId: 'builtin:cottage', x0: 4, y0: 4, quarterTurns: 0 })).not.toBeNull();
    const one = must(placeObject(base, { id: 'a', assetId: 'builtin:cottage', x0: 4, y0: 4, quarterTurns: 0 }));
    expect(placeObject(one, { id: 'b', assetId: 'builtin:cottage', x0: 5, y0: 5, quarterTurns: 0 })).toBeNull();
    expect(placeObject(one, { id: 'a', assetId: 'builtin:bench', x0: 7, y0: 7, quarterTurns: 0 })).toBeNull(); // duplicate id
    expect(placeObject(one, { id: 'BAD ID', assetId: 'builtin:bench', x0: 7, y0: 7, quarterTurns: 0 })).toBeNull();
    expect(placeObject(one, { id: 'c', assetId: 'builtin:nope', x0: 7, y0: 7, quarterTurns: 0 })).toBeNull();
  });

  it('lets lamps and benches stand on paved ground', () => {
    const road = paintTiles(meadow(), [[5, 5]], Terrain.Road);
    expect(placeObject(road, { id: 'l', assetId: 'builtin:lamp', x0: 5, y0: 5, quarterTurns: 0 })).not.toBeNull();
    expect(placeObject(road, { id: 'b', assetId: 'builtin:bench', x0: 5, y0: 5, quarterTurns: 0 })).not.toBeNull();
  });

  it('requires water for boats and allows piers to bridge the shore', () => {
    const base = meadow();
    const boat = getBuiltinAsset('builtin:boat');
    expect(boat && canPlace(base, boat, { x0: 4, y0: 4, w: 1, d: 2 })).toEqual({ ok: false, reason: 'needs_water' });
    // Rotated pier (4x1): needs at least half of its tiles over water.
    expect(placeObject(base, { id: 'p', assetId: 'builtin:pier', x0: 8, y0: 5, quarterTurns: 1 })).toBeNull(); // would touch the margin
    expect(placeObject(base, { id: 'p', assetId: 'builtin:pier', x0: 7, y0: 5, quarterTurns: 1 })).toBeNull(); // 3 land + 1 sea
    const bay = paintTiles(base, [[8, 5], [9, 5]], Terrain.Sea);
    expect(placeObject(bay, { id: 'p', assetId: 'builtin:pier', x0: 6, y0: 5, quarterTurns: 1 })).not.toBeNull(); // 2 land + 2 sea
  });

  it('clears trees under a new building, but trees cannot be planted on buildings', () => {
    let s = must(placeObject(meadow(), { id: 't1', assetId: 'builtin:tree_round', x0: 4, y0: 4, quarterTurns: 0 }));
    s = must(placeObject(s, { id: 't2', assetId: 'builtin:tree_pine', x0: 8, y0: 8, quarterTurns: 0 }));
    s = must(placeObject(s, { id: 'h', assetId: 'builtin:cottage', x0: 4, y0: 4, quarterTurns: 0 }));
    expect(s.objects.map((o) => o.id).sort()).toEqual(['h', 't2']);
    expect(placeObject(s, { id: 't3', assetId: 'builtin:tree_round', x0: 5, y0: 5, quarterTurns: 0 })).toBeNull();
  });

  it('never mutates the previous state (undo safety)', () => {
    const before = meadow();
    const tiles = before.grid.tiles.slice();
    const after = must(placeObject(before, { id: 'a', assetId: 'builtin:well', x0: 4, y0: 4, quarterTurns: 0 }));
    paintTiles(after, [[6, 6]], Terrain.Sand);
    expect(before.objects).toHaveLength(0);
    expect(Array.from(before.grid.tiles)).toEqual(Array.from(tiles));
  });
});

describe('moving, turning, scaling, removing', () => {
  const withCafe = (): EditState => must(placeObject(meadow(), { id: 'c', assetId: 'builtin:cafe', x0: 3, y0: 3, quarterTurns: 0 }));

  it('moves onto free land and refuses invalid targets without losing the object', () => {
    const s = withCafe();
    const moved = must(moveObject(s, 'c', 5, 6, 0));
    expect(moved.objects[0]).toMatchObject({ id: 'c', x: 6.5, z: 7 });
    expect(moveObject(s, 'c', 9, 9, 0)).toBeNull();
    expect(s.objects).toHaveLength(1);
  });

  it('may move onto tiles it currently occupies', () => {
    expect(moveObject(withCafe(), 'c', 4, 3, 0)).not.toBeNull();
  });

  it('keeps the owner and storeys when moving or rotating a building', () => {
    const s = withCafe();
    s.objects[0] = { ...s.objects[0], owner: 'owner', floors: 2 };
    const moved = must(moveObject(s, 'c', 4, 4, 0));
    expect(moved.objects[0]).toMatchObject({ owner: 'owner', floors: 2 });
    expect(must(rotateObject(moved, 'c')).objects[0]).toMatchObject({ owner: 'owner', floors: 2 });
  });

  it('rotates in place through all four quarter turns', () => {
    let s = withCafe();
    const initial = s.objects[0];
    const seen: number[] = [];
    for (let i = 0; i < 4; i++) {
      s = must(rotateObject(s, 'c'));
      seen.push(Math.round(s.objects[0].rot / (Math.PI / 2)));
    }
    expect(seen).toEqual([1, 2, 3, 0]);
    expect(s.objects[0]).toEqual(initial);
  });

  it('clamps scale to the allowed range of the asset', () => {
    const s = withCafe();
    expect(scaleObject(s, 'c', 99).objects[0].scale).toBe(1.15);
    expect(scaleObject(s, 'c', 0.01).objects[0].scale).toBe(0.9);
    expect(scaleObject(s, 'c', 1)).toBe(s); // unchanged -> same reference
  });

  it('removes by id and ignores unknown ids', () => {
    const s = withCafe();
    expect(removeObject(s, 'c').objects).toHaveLength(0);
    expect(removeObject(s, 'zzz')).toBe(s);
  });
});

describe('terrain painting', () => {
  it('paints inside the area and keeps the sea margin', () => {
    const s = paintTiles(meadow(), [[0, 0], [11, 11], [1, 1], [5, 5]], Terrain.Sand);
    expect(getTile(s.grid, 0, 0)).toBe(Terrain.Sea);
    expect(getTile(s.grid, 11, 11)).toBe(Terrain.Sea);
    expect(getTile(s.grid, 1, 1)).toBe(Terrain.Sand);
    expect(getTile(s.grid, 5, 5)).toBe(Terrain.Sand);
  });

  it('returns the same state when nothing changes', () => {
    const s = meadow();
    expect(paintTiles(s, [[5, 5]], Terrain.Grass)).toBe(s);
    expect(paintTiles(s, [[0, 0]], Terrain.Grass)).toBe(s);
  });

  it('cannot flood or pave under a building, but can change its lawn', () => {
    const s = must(placeObject(meadow(), { id: 'h', assetId: 'builtin:cottage', x0: 4, y0: 4, quarterTurns: 0 }));
    const sea = paintTiles(s, brushTiles(5, 5, 3), Terrain.Sea);
    for (const [x, y] of [[4, 4], [5, 4], [4, 5], [5, 5]]) expect(getTile(sea.grid, x, y)).toBe(Terrain.Grass);
    expect(getTile(sea.grid, 6, 6)).toBe(Terrain.Sea);
    expect(paintTiles(s, [[4, 4]], Terrain.Road)).toBe(s);
    expect(getTile(paintTiles(s, [[4, 4]], Terrain.Stone).grid, 4, 4)).toBe(Terrain.Stone);
  });

  it('clears trees on tiles turned into sea or road, keeps them on sand', () => {
    const s = must(placeObject(meadow(), { id: 't', assetId: 'builtin:tree_round', x0: 6, y0: 6, quarterTurns: 0 }));
    expect(paintTiles(s, [[6, 6]], Terrain.Sea).objects).toHaveLength(0);
    expect(paintTiles(s, [[6, 6]], Terrain.Road).objects).toHaveLength(0);
    expect(paintTiles(s, [[6, 6]], Terrain.Sand).objects).toHaveLength(1);
  });

  it('builds square brushes', () => {
    expect(brushTiles(5, 5, 1)).toEqual([[5, 5]]);
    expect(brushTiles(5, 5, 2)).toHaveLength(4);
    const three = brushTiles(5, 5, 3);
    expect(three).toHaveLength(9);
    expect(three).toContainEqual([4, 4]);
    expect(three).toContainEqual([6, 6]);
  });

  it('keeps enough sea under a pier across a stroke and subsequent strokes', () => {
    const before = must(placeObject({ grid: createGrid(12, 12, Terrain.Sea), objects: [] },
      { id: 'pier', assetId: 'builtin:pier', x0: 4, y0: 4, quarterTurns: 1 }));
    const stroke = paintTiles(before, [[4, 4], [4, 4], [5, 4], [6, 4], [7, 4]], Terrain.Sand);
    expect([4, 5, 6, 7].map(x => getTile(stroke.grid, x, 4))).toEqual([Terrain.Sand, Terrain.Sand, Terrain.Sea, Terrain.Sea]);
    expect(paintTiles(stroke, [[6, 4]], Terrain.Road)).toBe(stroke);
    expect(validateEdit(before, stroke)).toEqual([]);
    const stranded = { ...stroke, grid: { ...stroke.grid, tiles: stroke.grid.tiles.slice() } };
    setTile(stranded.grid, 6, 4, Terrain.Sand);
    expect(validateEdit(stroke, stranded)).not.toEqual([]);
    expect(validateEdit(stranded, paintTiles(stranded, [[2, 2]], Terrain.Sand))).toEqual([]);
  });
});

describe('pricing', () => {
  it('charges for added value and never pays out for removals', () => {
    const base = meadow();
    const withWell = must(placeObject(base, { id: 'w', assetId: 'builtin:well', x0: 4, y0: 4, quarterTurns: 0 }));
    expect(builtValue(withWell.objects)).toBe(400);
    expect(editCost(base.objects, withWell.objects)).toBe(400);
    expect(editCost(withWell.objects, base.objects)).toBe(0);
    expect(editCost(base.objects, must(placeObject(base, { id: 't', assetId: 'builtin:tree_round', x0: 4, y0: 4, quarterTurns: 0 })).objects)).toBe(0);
  });

  it('a demolished piece pays for nothing else in the same save, and moving a piece is free', () => {
    const base = meadow();
    const withWell = must(placeObject(base, { id: 'w', assetId: 'builtin:well', x0: 4, y0: 4, quarterTurns: 0 }));
    // The well knocked down and a bench put up in one save: the bench costs what a bench costs.
    const swapped = must(placeObject({ ...withWell, objects: [] }, { id: 'b', assetId: 'builtin:bench', x0: 6, y0: 6, quarterTurns: 0 }));
    expect(editCost(withWell.objects, swapped.objects)).toBe(100);
    // The same well under a new id is a new well.
    expect(editCost(withWell.objects, withWell.objects.map((o) => ({ ...o, id: 'w2' })))).toBe(400);
    // A village blossom tree razed beside a new well takes nothing off the well.
    const grove = must(placeObject(base, { id: 'v', assetId: 'builtin:tree_blossom', x0: 8, y0: 8, quarterTurns: 0 }));
    const cleared = must(placeObject({ ...grove, objects: [] }, { id: 'w', assetId: 'builtin:well', x0: 4, y0: 4, quarterTurns: 0 }));
    expect(editCost(grove.objects, cleared.objects)).toBe(400);
    // Moved, turned or rescaled: nothing new, nothing owed.
    expect(editCost(withWell.objects, withWell.objects.map((o) => ({ ...o, x: o.x + 1, rot: Math.PI / 2 })))).toBe(0);
  });
});

describe('validateEdit (server-side)', () => {
  it('accepts every generated island unchanged, and edits made through the editor', () => {
    for (const seed of ['a', 'b', 'dev-island']) {
      const gen = generateIsland({ seed, preset: 'showcase' });
      const before: EditState = { grid: gen.grid, objects: gen.objects };
      expect(validateEdit(before, before)).toEqual([]);
      const painted = paintTiles(before, brushTiles(20, 20, 3), Terrain.Sand);
      expect(validateEdit(before, painted)).toEqual([]);
    }
  });

  it('rejects forged submissions', () => {
    const before = meadow();
    const bad = (objects: EditState['objects'], grid = before.grid): string[] => validateEdit(before, { grid, objects });
    const cottage = { id: 'h', assetId: 'builtin:cottage', x: 5, z: 5, rot: 0, scale: 1 };
    expect(bad([cottage])).toEqual([]);
    expect(bad([{ ...cottage, x: 10.5, z: 10.5 }])).not.toEqual([]); // in the sea
    expect(bad([{ ...cottage, scale: 50 }])).not.toEqual([]);
    expect(bad([{ ...cottage, x: Number.NaN }])).not.toEqual([]);
    expect(bad([{ ...cottage, assetId: 'builtin:free_money' }])).not.toEqual([]);
    expect(bad([{ ...cottage, id: '<script>' }])).not.toEqual([]);
    expect(bad([cottage, { ...cottage }])).not.toEqual([]); // duplicate id
    expect(bad([cottage, { ...cottage, id: 'h2', x: 6, z: 6 }])).not.toEqual([]); // overlap
  });

  it('rejects terrain that breaks the coast or changes size', () => {
    const before = meadow();
    const land = createGrid(12, 12, Terrain.Grass);
    expect(validateEdit(before, { grid: land, objects: [] })).not.toEqual([]);
    expect(validateEdit(before, { grid: createGrid(13, 12, Terrain.Sea), objects: [] })).not.toEqual([]);
    const tall = { grid: createGrid(6, 12, Terrain.Sea), objects: [] };
    const edge = createGrid(6, 12, Terrain.Sea);
    setTile(edge, 0, 8, Terrain.Grass);
    expect(validateEdit(tall, { grid: edge, objects: [] })).not.toEqual([]);
  });

  it('rejects flooding an existing building by editing the grid directly', () => {
    const before = must(placeObject(meadow(), { id: 'h', assetId: 'builtin:cottage', x0: 4, y0: 4, quarterTurns: 0 }));
    const grid = createGrid(12, 12, Terrain.Sea);
    expect(validateEdit(before, { grid, objects: before.objects })).not.toEqual([]);
  });
});

describe('lots', () => {
  it('a lot must be buildable ground of a sensible size; trees on it do not matter', () => {
    const base = meadow();
    expect(canUseLot(base, { x0: 3, y0: 3, w: 2, d: 2 })).toBe(true);
    const field = { grid: createGrid(18, 18, Terrain.Grass), objects: [] };
    expect(canUseLot(field, { x0: 2, y0: 2, w: 12, d: 12 })).toBe(true); // as long as the largest piece of land
    expect(canUseLot(field, { x0: 2, y0: 2, w: 13, d: 2 })).toBe(false); // too long
    expect(canUseLot(base, { x0: 9, y0: 9, w: 2, d: 2 })).toBe(true); // three water tiles make a berth
    expect(canUseLot(base, { x0: 8, y0: 8, w: 3, d: 2 })).toBe(false); // too wet for a house and too dry for a boat
    const road = paintTiles(base, [[4, 4]], Terrain.Road);
    expect(canUseLot(road, { x0: 3, y0: 3, w: 2, d: 2 })).toBe(true);
    const tree = must(placeObject(base, { id: 't', assetId: 'builtin:tree_round', x0: 3, y0: 3, quarterTurns: 0 }));
    expect(canUseLot(tree, { x0: 3, y0: 3, w: 2, d: 2 })).toBe(true);
    const house = must(placeObject(base, { id: 'h', assetId: 'builtin:cottage', x0: 3, y0: 3, quarterTurns: 0 }));
    expect(canUseLot(house, { x0: 4, y0: 4, w: 2, d: 2 })).toBe(false);
  });

  it('clearing a lot removes only the plants standing on it, so a new plant can go there', () => {
    let s = must(placeObject(meadow(), { id: 't1', assetId: 'builtin:tree_round', x0: 3, y0: 3, quarterTurns: 0 }));
    s = must(placeObject(s, { id: 't2', assetId: 'builtin:tree_pine', x0: 7, y0: 7, quarterTurns: 0 }));
    s = must(placeObject(s, { id: 'w', assetId: 'builtin:well', x0: 5, y0: 5, quarterTurns: 0 }));
    // A tree cannot be planted on another tree...
    expect(placeObject(s, { id: 'n', assetId: 'builtin:tree_blossom', x0: 3, y0: 3, quarterTurns: 0 })).toBeNull();
    // ...until the lot is cleared.
    const cleared = clearNatureIn(s, { x0: 3, y0: 3, w: 1, d: 1 });
    expect(cleared.objects.map((o) => o.id).sort()).toEqual(['t2', 'w']);
    expect(placeObject(cleared, { id: 'n', assetId: 'builtin:tree_blossom', x0: 3, y0: 3, quarterTurns: 0 })).not.toBeNull();
    expect(clearNatureIn(s, { x0: 8, y0: 2, w: 1, d: 1 })).toBe(s);
  });
});
