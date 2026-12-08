import { expect, it } from 'vitest';
import type { BusinessResponse, EconomyResponse, InitResponse } from '../shared/api/contracts';
import { getBuiltinAsset } from '../shared/assets/catalog';
import { makeCustomAsset, mockGenerate } from '../shared/assets/custom';
import { describesMuseum } from '../shared/assets/purpose';
import { newEcoState, sliceOf, SLICE_MS } from '../shared/economy/sim';
import { compileBusiness } from '../shared/validation/business';
import { createMemoryKv } from './adapters/memoryKv';
import { createMockGenerator } from './adapters/providers';
import { createApi } from './app';
import { businessRecordKey, getBusiness, snapshotFor } from './services/businessService';
import { settleIsland } from './services/ecoService';
import { createIsland, storeIsland } from './services/islandService';
import { designPurpose, generateDesign } from './services/marketService';

it('recognizes the requested museum independently of a civic classification and leaves neighbouring businesses and museum signs alone', async () => {
  for (const brief of ['자연 박물관', '자연사박물관', '전시품이 있는 자연 박물관', '현수막이 걸린 자연사 박물관', 'Natural history museum with a café', 'a museum beside the library', 'museum with a poster outside']) expect(describesMuseum(brief), brief).toBe(true);
  for (const brief of ['박물관 옆에 놓을 카페', '자연 박물관 간판', '박물관 기념품 가게', '자연 박물관 홍보물', '박물관을 홍보하는 입간판', '박물관 전단지', 'a school next to a museum', 'a sign for a museum', 'museum gift shop', 'a poster advertising the museum', 'museum-themed poster']) expect(describesMuseum(brief), brief).toBe(false);
  const generator = { ...createMockGenerator(), classify: async () => ({ category: 'building', community: 'civic' }) };
  const order = { prompt: '자연 박물관', lot: [3, 2] as [number, number], price: 25, daily: false };
  expect(await designPurpose(generator, order)).toEqual({ category: 'building' });
  const issued = await generateDesign(createMemoryKv(), generator, { id: 'builder', name: 'Builder' }, order, { category: 'nature' });
  expect(issued.category).toBe('building');
  expect(issued.community).toBeUndefined();
});

it('adds entry to an existing museum shop while retaining its price, stock, employee and opening date when the owner first opens management', async () => {
  const kv = createMemoryKv();
  const now = 4000 * SLICE_MS;
  const island = createIsland('t3_museumshop', now);
  const building = island.objects.find(o => o.assetId === 'builtin:cafe')!;
  const asset = { ...getBuiltinAsset(building.assetId)!, id: 'gen:giftmuseum', creatorId: 'artist', name: 'Museum with gift shop', prompt: '자연 박물관', community: 'civic' as const };
  await kv.set('asset:' + asset.id, JSON.stringify(asset));
  building.owner = 'curator';
  building.ownerName = 'Curator';
  const facilities = { counter: 2 };
  const snapshot = snapshotFor(island, building, facilities, { staff: 1 })!;
  const proposal = { label: 'Coastal collection', offers: [{ kind: 'goods', name: 'Postcard' }] };
  const report = compileBusiness(snapshot, proposal, 'old-model');
  const offer = report.approved[0];
  offer.price = offer.priceRange[0];
  building.assetId = asset.id;
  await storeIsland(kv, island);
  const key = businessRecordKey(island.id, building.id);
  const openedAt = now - 86400000;
  await kv.set(key, JSON.stringify({ objectId: building.id, operatorId: 'curator', operatorName: 'Curator', description: 'Coastal collection', staff: 1, openedAt,
    facilities, interpreter: 'old-model', proposal, report, stock: { [offer.id]: 12 } }));
  await kv.set('eco:' + island.id, JSON.stringify(newEcoState(sliceOf(now) - 450)));
  const result = await getBusiness(kv, island, building.id, 'curator', now);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.message);
  expect(result.business.report.approved).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'exhibition', mode: 'admission' }),
    expect.objectContaining({ kind: 'goods', id: offer.id, name: offer.name, price: offer.price }),
  ]));
  expect(JSON.parse((await kv.get(key))!)).toMatchObject({ openedAt, staff: 1, stock: { [offer.id]: 12 }, operatorId: 'curator' });
  const after = await settleIsland(kv, island, now);
  expect(after.places.find(p => p.objectId === building.id)).toMatchObject({ licensed: true, salesToday: 0, revenueToday: 0 });
});

it.each(['civic', 'nature'] as const)('recovers a previously placed %s museum without retroactive ticket sales, and lets the owner set free or paid entry and hire staff', async (oldRole) => {
  const kv = createMemoryKv();
  let now = 4000 * SLICE_MS;
  let viewer = 'owner';
  const island = createIsland('t3_museum', now);
  const api = createApi({ kv, now: () => now, getContext: () => ({ postId: island.id, userId: viewer, username: viewer, subredditName: 'test' }) });
  const economy = async () => ((await (await api.request('/economy')).json()) as EconomyResponse).economy;
  await storeIsland(kv, island);
  await economy();
  const venue = island.objects.find(o => o.assetId === 'builtin:cafe')!;
  const prompt = '자연 박물관';
  const asset = oldRole === 'civic'
    ? { ...getBuiltinAsset(venue.assetId)!, id: 'gen:museum', name: 'Nature Museum', prompt, creatorId: 'artist', community: 'civic' as const }
    : makeCustomAsset('gen:museum', 'nature', mockGenerate('fern', 'nature'), { prompt, name: 'Nature Museum', footprint: [1, 1], creatorId: 'artist', creatorName: 'Artist' });
  await kv.set('asset:' + asset.id, JSON.stringify(asset));
  venue.assetId = asset.id;
  venue.owner = viewer;
  venue.ownerName = 'Owner';
  await storeIsland(kv, island);
  now += 150 * SLICE_MS;
  const init = await (await api.request('/init')).json() as InitResponse;
  const design = init.assets?.find(a => a.id === asset.id)!;
  expect(design.community).toBeUndefined();
  expect(design.category).toBe(oldRole === 'civic' ? 'building' : 'landmark');
  expect(design.footprint).toEqual(asset.footprint);
  expect(design.recipe ?? design.blueprint).toEqual(asset.recipe ?? asset.blueprint);
  expect(init.economy?.places.find(p => p.objectId === venue.id)).toMatchObject({ licensed: true, salesToday: 0, revenueToday: 0, community: null });
  const info = async () => (await (await api.request('/business/' + venue.id)).json() as BusinessResponse).business;
  const act = async (action: string, body: object, status = 200) => {
    const r = await api.request('/business/' + action, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ objectId: venue.id, ...body }) });
    expect(r.status).toBe(status);
    return r;
  };
  const opened = await info();
  const ticket = opened.report.approved[0];
  expect(ticket).toMatchObject({ mode: 'admission', kind: 'exhibition' });
  expect(ticket.price).toBeGreaterThan(0);
  expect(ticket.priceRange[0]).toBe(0);
  await act('price', { offerId: ticket.id, price: 0 });
  await act('staff', { delta: 1 });
  const staffed = await info();
  expect(staffed.staff).toBe(1);
  expect(staffed.report.approved[0].dailyLimit).toBeGreaterThan(ticket.dailyLimit);
  expect(staffed.report.approved[0].price).toBe(0);
  expect(staffed.report.dailyUpkeep - opened.report.dailyUpkeep).toBe(staffed.staffWage);
  now += 140 * SLICE_MS;
  const free = (await economy()).places.find(p => p.objectId === venue.id)!;
  expect(free.visitorsToday).toBeGreaterThan(0);
  expect(free.offers[0].soldToday).toBeGreaterThan(0);
  expect(free.revenueToday).toBe(0);
  // Walking in for free is a visit, not a sale: it fills neither the grade gauge nor the sales request.
  expect(free.salesToday).toBe(0);
  expect((await economy()).ownerNet[viewer]?.salesToday ?? 0).toBe(0);
  await act('price', { offerId: ticket.id, price: 2 });
  viewer = 'visitor';
  await act('staff', { delta: -1 }, 403);
  await act('price', { offerId: ticket.id, price: 0 }, 403);
  now += 140 * SLICE_MS;
  const paid = (await economy()).places.find(p => p.objectId === venue.id)!;
  expect(paid.offers[0].price).toBe(2);
  expect(paid.revenueToday).toBeGreaterThan(0);
  expect(paid.revenueToday).toBe((paid.offers[0].soldToday - free.offers[0].soldToday) * 2);
});
