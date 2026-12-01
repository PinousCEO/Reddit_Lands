import { expect, it } from 'vitest';
import type { BusinessResponse, EconomyResponse } from '../shared/api/contracts';
import { getBuiltinAsset } from '../shared/assets/catalog';
import { SLICE_MS } from '../shared/economy/sim';
import { LOCATION, compileBusiness, locationOf, planFloor, type BusinessSnapshot } from '../shared/validation/business';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';
import { createIsland, storeIsland } from './services/islandService';

const offers = [{ name: 'Coffee', kind: 'drink' as const, tier: 'everyday' as const }];
const shop = (over: Partial<BusinessSnapshot> = {}): BusinessSnapshot => {
  const bare: BusinessSnapshot = { asset: getBuiltinAsset('builtin:cafe')!, facilities: {}, roadAccess: true, surroundingsValue: 0, nearbyAttractions: 0, ...over };
  return { ...bare, facilities: planFloor(bare, offers).facilities };
};
const priced = (s: BusinessSnapshot) => compileBusiness(s, { label: 'Cafe', offers }, 'fixture');

it('prices a place by its size, its surroundings and how near a landmark stands', () => {
  const plain = priced(shop());
  const coffee = plain.approved[0];
  expect(plain.location).toMatchObject({ surroundings: 0, landmark: 0 });
  expect(plain.reasons.price).toHaveLength(3);

  // Trees and decoration around it.
  const pretty = priced(shop({ surroundingsValue: 4000 }));
  expect(pretty.approved[0].priceRange[1]).toBeGreaterThan(coffee.priceRange[1]);
  expect(pretty.approved[0].price).toBeGreaterThan(coffee.price);

  // A landmark: the nearer, the more. Past its reach it adds nothing.
  const beside = priced(shop({ nearestLandmark: { name: 'Lighthouse', distance: 2 } }));
  const down = priced(shop({ nearestLandmark: { name: 'Lighthouse', distance: 7 } }));
  const far = priced(shop({ nearestLandmark: { name: 'Lighthouse', distance: LOCATION.landmarkReach } }));
  expect(beside.location!.landmark).toBe(Math.round(100 * LOCATION.landmark));
  expect(beside.approved[0].price).toBeGreaterThan(down.approved[0].price);
  expect(down.approved[0].price).toBeGreaterThanOrEqual(coffee.price);
  expect(far.location!.landmark).toBe(0);
  expect(beside.reasons.price![2]).toContain('Lighthouse');

  // The same shop on a larger lot.
  const cafe = getBuiltinAsset('builtin:cafe')!;
  const large = shop({ asset: { ...cafe, footprint: [8, 6] } });
  expect(locationOf(large).size).toBeGreaterThan(locationOf(shop()).size);
  expect(priced(large).approved[0].price).toBeGreaterThan(coffee.price);

  // The goods cost the owner the same wherever they are sold: a good spot is all profit.
  expect(beside.approved[0].unitCost).toBe(coffee.unitCost);
  // The best spot there is charges about three quarters more than the worst.
  const best = locationOf(shop({ asset: { ...cafe, footprint: [12, 12] }, surroundingsValue: 1e6, nearestLandmark: { name: 'x', distance: 0 } }));
  expect(best.bonus).toBeCloseTo(LOCATION.size + LOCATION.surroundings + LOCATION.landmark, 2);
});

it('a landmark built beside an open shop raises its prices without the owner doing anything, and the owner keeps where their price stood', async () => {
  const kv = createMemoryKv();
  let now = 4000 * SLICE_MS;
  const island = createIsland('t3_location', now);
  const venue = island.objects.find(o => o.assetId === 'builtin:cafe')!;
  venue.owner = 'owner';
  venue.ownerName = 'Owner';
  // No landmark anywhere near at first.
  const landmarks = island.objects.filter(o => getBuiltinAsset(o.assetId)?.category === 'landmark');
  island.objects = island.objects.filter(o => !landmarks.includes(o));
  await storeIsland(kv, island);
  const api = createApi({ kv, now: () => now, getContext: () => ({ postId: island.id, userId: 'owner', username: 'owner', subredditName: 'test' }) });
  const post = (path: string, body: unknown) => api.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const opened = ((await (await post('/business/validate', { objectId: venue.id, description: 'Coffee and cake' })).json()) as BusinessResponse).business;
  const before = opened.report.approved[0];
  expect(opened.report.location?.landmark).toBe(0);
  // The owner asks the least the license allows.
  await post('/business/price', { objectId: venue.id, offerId: before.id, price: before.priceRange[0] });

  island.objects.push({ ...landmarks[0], x: venue.x + 3, z: venue.z });
  await storeIsland(kv, { ...island, revision: island.revision });
  now += 2 * SLICE_MS;
  const economy = ((await (await api.request('/economy')).json()) as EconomyResponse).economy;
  const place = economy.places.find(p => p.objectId === venue.id)!;
  const business = ((await (await api.request('/business/' + venue.id)).json()) as BusinessResponse).business;
  const after = business.report.approved.find(o => o.id === before.id)!;
  expect(business.report.location!.landmark).toBeGreaterThan(0);
  expect(after.priceRange[1]).toBeGreaterThan(before.priceRange[1]);
  // Still the cheapest the license allows, which is now more.
  expect(after.price).toBe(after.priceRange[0]);
  expect(after.price).toBeGreaterThanOrEqual(before.priceRange[0]);
  expect(place.offers.find(o => o.id === before.id)!.price).toBe(after.price);
});
