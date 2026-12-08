import { describe, it, expect } from 'vitest';
import { getOrCreateIsland, islandKey, planIslandEdit, planLandPurchase } from './services/islandService';
import { createMemoryKv } from './adapters/memoryKv';
import { chooseFishingCourt } from '../shared/world/fishingCourt';
import { overlaps } from '../shared/world/land';
import { encodeGrid, createGrid, Terrain } from '../shared/world/terrain';
import type { IslandDTO } from '../shared/api/contracts';

describe('public coastal fishing grounds', () => {
  it('moves the fishing monument offshore once and lets the old coastal lot be purchased and edited', async () => {
    const grid = createGrid(20, 20);
    for (let z = 4; z < 16; z++) for (let x = 4; x < 17; x++) grid.tiles[z * 20 + x] = Terrain.Sand;
    const island: IslandDTO = {
      id: 'harbor',
      name: 'Bay',
      seed: 12,
      grid: encodeGrid(grid),
      objects: [],
      claims: [],
      revision: 3,
      createdAt: 0,
      rulesVersion: 1,
    };
    const former = { x0: 6, y0: 8, w: 5, d: 5 };
    island.grid.fishingCourt = former;
    island.claims = [{ x0:12, y0:9, w:2, d:2, id:'old-plot', owner:'old', ownerName:'Old' }];
    const kv = createMemoryKv();
    await kv.set(islandKey(island.id), JSON.stringify(island));
    const [live, concurrent] = await Promise.all([getOrCreateIsland(kv, 'harbor', 1), getOrCreateIsland(kv, 'harbor', 1)]);
    const rect = live.grid.fishingCourt!;
    expect(live).toEqual(concurrent);
    expect(live.revision).toBe(4);
    expect(live.grid.t).toBe(island.grid.t);
    expect(live.claims).toEqual(island.claims);
    expect(rect).toEqual(chooseFishingCourt(island));
    expect([rect.w, rect.d]).toEqual([5, 5]);
    expect(rect.y0).toBeGreaterThanOrEqual(grid.height);
    expect(overlaps(rect, former)).toBe(false);
    const you = {id:'you', name:'You'};
    expect(planLandPurchase(live, rect, you).ok).toBe(false);
    const purchase = planLandPurchase(live, former, you);
    expect(purchase.ok).toBe(true);
    if (!purchase.ok) throw Error('Expected released land to be available');
    const owned = purchase.next, tiles = owned.grid.t.split('');
    tiles[former.y0 * grid.width + former.x0] = String(Terrain.Grass);
    const edited = planIslandEdit(owned, {
      revision: owned.revision, objects: [...owned.objects, { id:'coastal-bench', assetId:'builtin:bench', x:6.5, z:8.5, rot:0, scale:1 }], grid: { ...owned.grid, t:tiles.join(''), fishingCourt:former }
    }, you.id, true);
    expect(edited.ok).toBe(true);
    if (edited.ok) expect(edited.next.grid.fishingCourt).toEqual(rect);
    expect(await getOrCreateIsland(kv, 'harbor', 2)).toEqual(live);
  });
});
