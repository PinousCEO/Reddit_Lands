import { expect, it } from 'vitest';
import type { BusinessResponse, CreateAssetResponse, EconomyResponse, InitResponse } from '../shared/api/contracts';
import { makeCustomAsset } from '../shared/assets/custom';
import { describesVenue, marineSubject, mockMarine, vesselFootprint } from '../shared/assets/marine';
import { SLICE_MS } from '../shared/economy/sim';
import { createMemoryKv } from './adapters/memoryKv';
import { createMockGenerator } from './adapters/providers';
import { createApi } from './app';
import { businessRecordKey as storedKey } from './services/businessService';
import { createIsland, storeIsland } from './services/islandService';
import { designPurpose } from './services/marketService';

it('takes the shape from the words and the use from the model: a ship-shaped resort is a business that floats', async () => {
  // The words say it is a hull.
  for (const brief of ['선박 모양 리조트', 'a ship-shaped resort', '작은 선박', 'a sailing boat']) expect(marineSubject(brief), brief).toBe('boat');
  expect(marineSubject('흰색 유람선')).toBe('liner');
  expect(marineSubject('유람선 선착장')).toBe('pier');
  expect(describesVenue('선박 모양 리조트')).toBe(true);
  expect(describesVenue('작은 선박')).toBe(false);

  const order = (prompt: string) => ({ prompt, lot: [6, 4] as [number, number], price: 25, daily: false });
  const model = (answer: unknown, asked: string[] = []) => ({ ...createMockGenerator(), isMock: false, classify: async (prompt: string) => { asked.push(prompt); return answer; } });
  // The model is asked, and its judgment of what the thing is used as decides.
  const asked: string[] = [];
  expect(await designPurpose(model({ category: 'building', community: 'none' }, asked), order('a paddle steamer where guests stay the night'))).toEqual({ category: 'building' });
  expect(asked).toEqual(['a paddle steamer where guests stay the night']);
  expect(await designPurpose(model({ category: 'decor', community: 'none' }), order('선박 모양 리조트'))).toEqual({ category: 'decor' });
  expect(await designPurpose(model({ category: 'building', community: 'none' }), order('선박 모양 리조트'))).toEqual({ category: 'building' });
  // A boarding pier stays a pier whatever it is called.
  expect(await designPurpose(model({ category: 'building', community: 'none' }), order('유람선 선착장'))).toEqual({ category: 'landmark' });
  // With no model to ask, or one that fails, the keyword list stands in.
  expect(await designPurpose(createMockGenerator(), order('선박 모양 리조트'))).toEqual({ category: 'building' });
  expect(await designPurpose(createMockGenerator(), order('작은 선박'))).toEqual({ category: 'decor' });
  expect(await designPurpose({ ...createMockGenerator(), isMock: false, classify: async () => { throw new Error('offline'); } }, order('유람선 호텔'))).toEqual({ category: 'building' });
});

it('a vessel keeps only the water under its hull', () => {
  const liner = mockMarine('liner', 'cruise ship');
  // A hull is about three times as long as it is wide: a square berth is mostly open water.
  expect(vesselFootprint(liner, [12, 12])).toEqual([12, 4]);
  expect(vesselFootprint(liner, [6, 12])).toEqual([4, 12]);
  // A side changes by whole pairs of tiles, so a moored ship does not shift by half a tile.
  expect(vesselFootprint(liner, [5, 12])).toEqual([5, 12]);
  expect(vesselFootprint(liner, [4, 2])).toEqual([4, 2]);
  expect(vesselFootprint(liner, [3, 1])).toEqual([3, 1]);
  expect(vesselFootprint(mockMarine('pier', 'pier'), [12, 12])).toEqual([12, 12]);
  const ship = makeCustomAsset('gen:ship', 'decor', liner, { prompt: '유람선', creatorId: 'a', creatorName: 'A', footprint: [12, 12] });
  expect(ship.footprint).toEqual([12, 4]);
});

it('a ship-shaped resort ordered in the Studio is issued as a floating place of business on the water its hull covers', async () => {
  const kv = createMemoryKv();
  const island = createIsland('t3_resort_new', 4000 * SLICE_MS);
  await storeIsland(kv, island);
  const api = createApi({ kv, openBuild: () => true, now: () => 4000 * SLICE_MS, getContext: () => ({ postId: island.id, userId: 't2_owner', username: 'owner', subredditName: 'test' }) });
  const post = (path: string, body: unknown) => api.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const made = (await (await post('/assets/create', { prompt: '선박 모양 리조트', footprint: [12, 10] })).json()) as CreateAssetResponse;
  expect(made.asset).toMatchObject({ category: 'building', onWater: true, footprint: [12, 4] });
  expect(made.asset.marine).toBeDefined();
  // A boat that is only a boat is still something to look at.
  const boat = (await (await post('/assets/create', { prompt: '작은 선박', footprint: [3, 1] })).json()) as CreateAssetResponse;
  expect(boat.asset).toMatchObject({ category: 'decor', onWater: true });
});

it('recovers a resort once issued as a boat: it gives back unused water, opens by itself and earns from stays', async () => {
  const kv = createMemoryKv();
  let now = 4000 * SLICE_MS;
  let viewer = 'owner';
  const island = createIsland('t3_resort', now);
  const api = createApi({ kv, now: () => now, getContext: () => ({ postId: island.id, userId: viewer, username: viewer, subredditName: 'test' }) });
  const economy = async () => ((await (await api.request('/economy')).json()) as EconomyResponse).economy;
  await storeIsland(kv, island);
  await economy();
  // What the older rules stored for "a ship-shaped resort": a boat to look at, on the whole square that was marked.
  const prompt = '선박 모양 리조트';
  const old = { id: 'gen:resort', name: '선박 리조트', category: 'decor', walkable: false, onWater: true, creatorId: viewer, creatorName: 'Owner', prompt,
    fitModelToFootprint: true, footprint: [12, 12], marine: mockMarine('liner', prompt), scaleRange: [0.85, 1.12], cost: 14480 };
  await kv.set('asset:' + old.id, JSON.stringify(old));
  const venue = island.objects.find(o => o.assetId === 'builtin:cafe')!;
  venue.assetId = old.id;
  venue.owner = viewer;
  venue.ownerName = 'Owner';
  await storeIsland(kv, island);

  now += 20 * SLICE_MS;
  const init = (await (await api.request('/init')).json()) as InitResponse;
  const design = init.assets?.find(a => a.id === old.id)!;
  expect(design.category).toBe('building');
  expect(design.footprint).toEqual([12, 4]);
  expect(design.marine).toEqual(old.marine);
  // The stored design keeps its shape and gives the water back for good.
  expect(JSON.parse((await kv.get('asset:' + old.id))!).footprint).toEqual([12, 4]);
  const place = init.economy?.places.find(p => p.objectId === venue.id);
  expect(place).toMatchObject({ licensed: true, revenueToday: 0 });
  expect(place!.offers.some(o => o.mode === 'service')).toBe(true);
  // It keeps the name of its design, and what it offers is named for the resort, not for its shape.
  expect(place!.label).toBe(old.name);
  expect(place!.offers[0].name).toBe('Resort Room');

  const business = ((await (await api.request('/business/' + venue.id)).json()) as BusinessResponse).business;
  expect(business.canOperate).toBe(true);
  expect(business.report.approved.find(o => o.kind === 'lodging')).toBeDefined();
  now += 600 * SLICE_MS;
  const later = (await economy()).places.find(p => p.objectId === venue.id)!;
  expect(later.salesToday).toBeGreaterThan(0);
  expect(later.revenueToday).toBeGreaterThan(0);
  // A license issued while the keyword rules still named the offer after the ship's shape is put right.
  const stored = JSON.parse((await kv.get(storedKey(island.id, venue.id)))!);
  stored.report.label = 'Lodging';
  stored.report.approved[0].name = '모양 리조트';
  stored.proposal = { offers: [{ name: '모양 리조트', kind: 'lodging' }] };
  await kv.set(storedKey(island.id, venue.id), JSON.stringify(stored));
  now += 2 * SLICE_MS;
  const renamed = (await economy()).places.find(p => p.objectId === venue.id)!;
  expect(renamed.label).toBe(old.name);
  expect(renamed.offers[0].name).toBe('Resort Room');
  expect(renamed.staff).toBe(0);
  // A visitor cannot run it.
  viewer = 'visitor';
  expect((await api.request('/business/' + venue.id)).status).toBe(403);
});
