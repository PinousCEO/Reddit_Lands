import { expect, it } from 'vitest';
import type { BusinessResponse, EconomyResponse } from '../shared/api/contracts';
import { getBuiltinAsset } from '../shared/assets/catalog';
import { makeCustomAsset, mockGenerate } from '../shared/assets/custom';
import { FAME, SLICE_MS, SLICES_PER_DAY, fameResidents } from '../shared/economy/sim';
import { decodeGrid, Terrain } from '../shared/world/terrain';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';
import { createIsland, storeIsland } from './services/islandService';

/** Two identical cafes far apart; optionally a block of homes built beside the first. */
const world = async (homes: boolean) => {
  const kv = createMemoryKv();
  let now = 4000 * SLICES_PER_DAY * SLICE_MS;
  const island = createIsland('t3_homes', now);
  const grid = decodeGrid(island.grid);
  const near = island.objects.find(o => o.assetId === 'builtin:cafe')!;
  // The same cafe again on the farthest free grass from the first.
  let far = { x: near.x, z: near.z, d: 0 };
  for (let y = 4; y < grid.height - 4; y++) for (let x = 4; x < grid.width - 4; x++) {
    if (grid.tiles[y * grid.width + x] !== Terrain.Grass || grid.tiles[y * grid.width + x + 1] !== Terrain.Grass) continue;
    if (island.objects.some(o => !/tree|bush|rock/.test(o.assetId) && Math.hypot(o.x - x, o.z - y) < 3)) continue;
    const d = Math.hypot(x - near.x, y - near.z);
    if (d > far.d) far = { x: x + 0.5, z: y, d };
  }
  const other = { ...near, id: 'far-cafe', x: far.x, z: far.z };
  island.objects.push(other);
  for (const shop of [near, other]) { shop.owner = 'owner'; shop.ownerName = 'Owner'; }
  if (homes) {
    const block = makeCustomAsset('gen:homes', 'building', mockGenerate('a row of terraced houses', 'building', [4, 4]),
      { prompt: 'a row of terraced houses', creatorId: 'owner', creatorName: 'Owner', footprint: [4, 4], community: 'housing' });
    await kv.set('asset:' + block.id, JSON.stringify(block));
    island.objects.push({ ...near, id: 'homes', assetId: block.id, x: near.x, z: near.z + 4, owner: 'owner', ownerName: 'Owner' });
  }
  await storeIsland(kv, island);
  const api = createApi({ kv, now: () => now, getContext: () => ({ postId: island.id, userId: 'owner', username: 'owner', subredditName: 'test' }) });
  const post = (path: string, body: unknown) => api.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  for (const shop of [near, other]) {
    const opened = await post('/business/validate', { objectId: shop.id, description: 'Coffee and cake' });
    expect(opened.ok, await opened.clone().text()).toBe(true);
    void ((await opened.json()) as BusinessResponse);
  }
  const economy = async () => ((await (await api.request('/economy')).json()) as EconomyResponse).economy;
  await economy();
  now += (SLICES_PER_DAY - 2) * SLICE_MS;
  const day = await economy();
  const sales = (id: string) => day.places.find(p => p.objectId === id)!.salesToday;
  // A few slices later it is tomorrow: yesterday's books are closed.
  now += 4 * SLICE_MS;
  const tomorrow = await economy();
  return { population: day.population, near: sales(near.id), far: sales(other.id), distance: Math.round(far.d), homes: day.places.find(p => p.objectId === 'homes'),
    day, tomorrow, nearId: near.id, farId: other.id };
};

it('homes bring residents, and the shops beside them sell more than the same shop far away', async () => {
  const before = await world(false);
  const after = await world(true);
  console.log('homes experiment', JSON.stringify({ before: [before.population, before.near, before.far], after: [after.population, after.near, after.far], homes: after.homes?.residents }));
  expect(getBuiltinAsset('gen:homes')?.community).toBe('housing');
  // The block is counted as people living on the island.
  expect(after.homes!.residents).toBeGreaterThan(0);
  expect(after.population).toBe(before.population + after.homes!.residents);
  // Its residents step out of their own door: the cafe beside them gains far more custom than the one across the island.
  expect(after.near).toBeGreaterThan(before.near);
  expect(after.near - before.near).toBeGreaterThan(after.far - before.far);
});

it('a place that was busy yesterday brings newcomers today, and a quiet one does not', async () => {
  expect(fameResidents(0)).toBe(0);
  expect(fameResidents(FAME.ordinary)).toBe(0);
  expect(fameResidents(FAME.ordinary + FAME.crowd)).toBeGreaterThanOrEqual(5);
  expect(fameResidents(1e6)).toBe(FAME.residents);

  const { day, tomorrow, nearId, farId } = await world(false);
  // On the first day nobody is famous yet.
  expect(day.places.every(p => p.fame === 0)).toBe(true);
  const visitors = (id: string) => day.places.find(p => p.objectId === id)!.visitorsToday;
  const fame = (id: string) => tomorrow.places.find(p => p.objectId === id)!.fame;
  // The cafe in the middle of the village was full all day; the one at the far shore was not.
  expect(visitors(nearId)).toBeGreaterThan(FAME.ordinary);
  expect(fame(nearId)).toBe(fameResidents(visitors(nearId)));
  expect(fame(nearId)).toBeGreaterThan(0);
  expect(fame(farId)).toBe(fameResidents(visitors(farId)));
  // The island's head count is yesterday's plus everyone its well-known places brought: shops and sights alike.
  const drawn = tomorrow.places.reduce((sum, p) => sum + p.fame, 0);
  expect(drawn).toBeGreaterThan(fame(nearId));
  expect(tomorrow.population).toBe(day.population + drawn);
});
