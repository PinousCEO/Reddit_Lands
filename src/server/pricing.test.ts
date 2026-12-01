import { expect, it } from 'vitest';
import type { BusinessResponse, CreateAssetResponse, EconomyResponse, SaveIslandResponse } from '../shared/api/contracts';
import { makeCustomAsset, mockGenerate } from '../shared/assets/custom';
import { decodeGrid, encodeGrid, Terrain } from '../shared/world/terrain';
import { placeObject, type EditState } from '../shared/world/editor';
import { OFFER_KINDS, OFFER_RULES, RULES_VERSION, compileBusiness, planFloor, type BusinessSnapshot } from '../shared/validation/business';
import { BENCHMARKS, designGold, isStandaloneVending } from '../shared/economy/benchmarks';
import { advance, newEcoState, SLICES_PER_DAY, type SimBusiness } from '../shared/economy/sim';
import { createApi } from './app';
import { createMemoryKv } from './adapters/memoryKv';
import { BENCHMARK_KEY, loadBenchmarks } from './services/benchmarkService';
import { useStock } from './services/businessService';
import { createMockGenerator, createSandboxGold } from './adapters/providers';
import { createAsset, ownedAssetIds } from './services/marketService';
import { createIsland, storeIsland } from './services/islandService';

it('charges the quoted design fee and licenses a 1-tile machine beside a 15-tile cafe under the stored tariff', async () => {
  const kv = createMemoryKv();
  const previousTariff = JSON.stringify({ version: 1, vending: { buildCoins: 940 } });
  await kv.set('economy:benchmarks:v1', previousTariff);
  const island = createIsland('t3_tariffs', 1000);
  const grid = decodeGrid(island.grid);
  for (let y = 4; y < 15; y++) for (let x = 4; x < 15; x++) grid.tiles[y * grid.width + x] = Terrain.Road;
  await storeIsland(kv, { ...island, objects: [], grid: encodeGrid(grid) });
  const api = createApi({ kv, openBuild: () => true, now: () => 1000,
    getContext: () => ({ userId: 'owner', username: 'Owner', postId: island.id, subredditName: 'sub' }),
    // A provider that returns a cafe even for the cabinet and overestimates every item's worth.
    generator: { name: 'fixture', isMock: true, generate: async () => mockGenerate('a coffee cafe', 'building') },
    interpreter: { name: 'fixture', isMock: true, interpret: (description) => ({
      label: description, offers: [{ name: description.includes('Coke') ? 'Coke' : 'Coffee', kind: 'drink', tier: 'luxury', worth: 50000 }],
    }) },
  });
  const post = async <T>(path: string, body: unknown): Promise<T> => {
    const res = await api.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect(res.status).toBe(200);
    return await res.json() as T;
  };
  const build = (prompt: string) => post<CreateAssetResponse>('/assets/create', { prompt, category: 'building', footprint: [3, 5], gold: 1 });
  const vending = await build('Coke Vending Machine');
  const cafe = await build('Coffee cafe');
  expect(vending).toMatchObject({ charged: 5, asset: { cost: 400, footprint: [1, 1], vending: true, blueprint: { volumes: [] } } });
  expect(cafe).toMatchObject({ charged: 50, asset: { footprint: [3, 5] }, gold: { balance: 45 } });
  expect(cafe.asset.cost).toBeGreaterThan(vending.asset.cost * 5);
  expect(JSON.parse((await kv.get(BENCHMARK_KEY))!)).toMatchObject({ version: BENCHMARKS.version, vending: { buildCoins: 400 }, facilities: { kitchen: { output: 900 } } });
  expect(await kv.get('economy:benchmarks:v1')).toBe(previousTariff);

  let state: EditState = { grid, objects: [] };
  for (const [id, asset, x0] of [['machine', vending.asset, 6], ['cafe', cafe.asset, 7]] as const) {
    const next = placeObject(state, { id, assetId: asset.id, x0, y0: 6, quarterTurns: 0 });
    expect(next).toBeTruthy();
    state = next!;
  }
  const save = await post<SaveIslandResponse>('/island/save', { revision: island.revision, grid: encodeGrid(grid), objects: state.objects });
  expect(save.charged).toBe(0);
  const business = async (id: string) => ((await (await api.request('/business/' + id)).json()) as BusinessResponse).business;
  const machine = await business('machine');
  const shop = await business('cafe');
  const can = machine.report.approved[0];
  const coffee = shop.report.approved[0];
  expect(can).toMatchObject({ kind: 'beverage', price: 4, unitCost: 2, dailyLimit: 180 });
  expect(coffee.kind).toBe('drink');
  expect(coffee.price).toBeGreaterThan(can.price * 2);
  expect(coffee.dailyLimit).toBeGreaterThan(can.dailyLimit * 3);
  expect(shop.report.capacity).toBeGreaterThan(machine.report.capacity);

  // Pre-tariff asset and license, including an old price above today's cap.
  const assetKey = 'asset:' + vending.asset.id;
  await kv.set(assetKey, JSON.stringify({ ...vending.asset, benchmarkVersion: undefined, footprint: [2, 2], cost: 2020 }));
  const licenseKey = 'biz:' + island.id + ':machine';
  const old = JSON.parse((await kv.get(licenseKey))!);
  old.report.rulesVersion = RULES_VERSION - 1;
  old.report.approved[0] = { ...old.report.approved[0], price: 20, kind: 'drink', id: 'drink' };
  old.stock = { drink: 16 };
  old.report.approved[0].dailyLimit = 600;
  old.facilities = { counter: 4 };
  await kv.set(licenseKey, JSON.stringify(old));
  const migrated = await business('machine');
  expect(migrated.report.rulesVersion).toBe(RULES_VERSION);
  expect(migrated.facilities).toEqual({ counter: 1 });
  expect(migrated.report.approved[0].price).toBe(can.priceRange[1]);
  expect(migrated.stock[0]).toMatchObject({ offerId: 'drink', left: 16 });
  expect(await useStock(kv, island.id, 'machine', { drink: 2 })).toEqual({ drink: 2 });
  const repriced = await post<BusinessResponse>('/business/price', { objectId: 'machine', offerId: 'drink', price: 5 });
  expect(repriced.business.report.approved[0]).toMatchObject({ id: 'drink', kind: 'beverage', price: 5 });
  expect(repriced.business.stock[0]).toMatchObject({ offerId: 'drink', left: 14 });
  expect(JSON.parse((await kv.get(assetKey))!)).toMatchObject({ footprint: [1, 1], cost: 400, benchmarkVersion: BENCHMARKS.version });
  const { economy } = (await (await api.request('/economy')).json()) as EconomyResponse;
  expect(economy.places.find(p => p.objectId === 'machine')?.offers[0]).toMatchObject({ price: 5, dailyLimit: 180 });
});

it('prices and licenses every supported family from a complete stored edition', async () => {
  const benchmarks = await loadBenchmarks(createMemoryKv());
  expect(Object.keys(benchmarks.unitCoins).sort()).toEqual([...OFFER_KINDS].sort());
  const base: BusinessSnapshot = { benchmarks, roadAccess: true, nearbyAttractions: 0, surroundingsValue: 0, facilities: {},
    asset: { id: 'test:lot', name: 'Test lot', category: 'building', footprint: [5, 5], scaleRange: [1, 1], cost: 3000, walkable: false } };
  for (const kind of OFFER_KINDS) {
    const offer = { kind, name: kind, tier: 'everyday', worth: 999999 };
    const facilities = planFloor(base, [offer]).facilities;
    const report = compileBusiness({ ...base, facilities }, { offers: [offer] }, 'fixture');
    expect(report.rejected, kind).toEqual([]);
    const licensed = report.approved[0];
    const admission = OFFER_RULES[kind].mode === 'admission';
    expect(licensed.priceRange[0], kind).toBe(admission ? 0 : Math.max(1, Math.round(benchmarks.unitCoins[kind] * benchmarks.licensing.minimumShare)));
    expect(licensed.unitCost, kind).toBe(Math.round(benchmarks.unitCoins[kind] * benchmarks.licensing.unitCostShare[licensed.mode]));
    expect(licensed.dailyLimit, kind).toBeGreaterThan(0);
    expect(licensed.price, kind).toBeGreaterThan(0);
    expect(licensed.price, kind).toBeLessThanOrEqual(licensed.priceRange[1]);
  }
  const offers = [{ name: 'Coffee maker', kind: 'goods' as const, tier: 'premium' }, { name: 'Laptop case', kind: 'goods' as const, tier: 'nice' }];
  const shelf = { ...base, facilities: planFloor(base, offers).facilities };
  const first = compileBusiness(shelf, { offers }, 'fixture');
  expect(first.approved.map(o => o.scale)).toEqual([BENCHMARKS.tierScale.premium, BENCHMARKS.tierScale.nice]);
  const adjusted = first.approved.map(o => ({ ...o, price: o.priceRange[0] }));
  const reversed = compileBusiness(shelf, { offers: [...offers].reverse() }, 'fixture', adjusted).approved;
  expect(reversed).toEqual(adjusted.reverse());
});

it.each(['Museum with a vending machine', 'Retail shop with a Coke vending machine',
  'Station containing a vending machine', '자판기가 있는 박물관', '콜라 자판기가 있는 가게'])('keeps the venue and its full footprint for %s', prompt => {
  expect(isStandaloneVending(prompt)).toBe(false);
  expect(designGold(prompt, [3, 5])).toBe(50);
  const asset = makeCustomAsset('test:venue', 'building', mockGenerate(prompt, 'building'), { prompt, footprint: [3, 5], creatorId: 'u', creatorName: 'U' });
  expect(asset.vending).toBeFalsy();
  expect(asset.footprint).toEqual([3, 5]);
  expect(asset.blueprint?.volumes.length).toBeGreaterThan(0);
});

it.each(['Coke vending machine next to a museum', '박물관 옆 콜라 자판기', '음료 자판기'])('recognizes a standalone cabinet for %s', prompt => {
  expect(isStandaloneVending(prompt)).toBe(true);
  expect(designGold(prompt, [3, 5])).toBe(5);
});

it('only issues designs that can be paid for when requests overlap', async () => {
  const kv = createMemoryKv();
  const payment = createSandboxGold(kv);
  const results = await Promise.all(Array.from({ length: 4 }, () => createAsset(kv, createMockGenerator(), payment,
    { id: 'owner', name: 'Owner' }, { prompt: 'Cafe', category: 'building', footprint: [3, 5] })));
  const ids = results.flatMap(r => r.ok ? [r.asset.id] : []);
  expect(ids).toHaveLength(2);
  expect(results.filter(r => !r.ok && r.code === 'insufficient_gold')).toHaveLength(2);
  expect(await payment.balance('owner')).toBe(0);
  expect((await ownedAssetIds(kv, 'owner')).sort()).toEqual([...ids].sort());
  expect(JSON.parse((await kv.get('created:owner'))!).sort()).toEqual([...ids].sort());
});

it('books, toys and flowers draw different customers at the same retail price and premises', () => {
  const shop = (name: string, x: number, purpose?: unknown): SimBusiness => {
    const snapshot: BusinessSnapshot = { asset: { id: 'test:shop', name: 'Store', category: 'building', footprint: [3, 5],
      scaleRange: [1, 1], cost: 3000, walkable: false }, roadAccess: true, nearbyAttractions: 0, surroundingsValue: 0, facilities: { counter: 3 } };
    const report = compileBusiness(snapshot, { offers: [{ name, kind: 'goods', tier: 'nice', purpose, satisfies: { hunger: 999 } }] }, 'fixture');
    return { objectId: String(x), x, z: 10, name, offers: report.approved, operatorId: 'u' + x, operatorName: 'U', lotArea: 15,
      attraction: report.attraction, quality: report.quality, dailyUpkeep: report.dailyUpkeep };
  };
  const books = shop('Books', 10, 'fashion');
  expect(books.offers[0].satisfies).toEqual(BENCHMARKS.retail.reading.satisfies);
  expect(shop('역사 소설', 10).offers[0].satisfies).toEqual(books.offers[0].satisfies);
  expect(shop('장난감', 10).offers[0].satisfies).toEqual(BENCHMARKS.retail.playthings.satisfies);
  expect(shop('장미', 10).offers[0].satisfies).toEqual(BENCHMARKS.retail.flowers.satisfies);
  expect(shop('노트북', 10).offers[0].satisfies).toEqual(BENCHMARKS.retail.electronics.satisfies);
  expect(shop('Unfamiliar item', 10, 'home').offers[0].satisfies).toEqual(BENCHMARKS.retail.home.satisfies);
  expect(shop('Unfamiliar item', 10, { brain: 999 }).offers[0].satisfies).toEqual(BENCHMARKS.retail.general.satisfies);
  const means: Record<string, number> = {};
  for (const name of ['Novels', 'Toys', 'Flowers']) {
    const neighbor = shop(name, 13);
    expect(neighbor.offers[0].price).toBe(books.offers[0].price);
    expect(neighbor.offers[0].dailyLimit).toBe(books.offers[0].dailyLimit);
    const sales = [17, 29, 41, 53, 67, 79].map(seed =>
      advance(newEcoState(0), seed, [books, neighbor], SLICES_PER_DAY - 1).state.today[books.objectId].sales);
    means[name] = sales.reduce((sum, n) => sum + n, 0) / sales.length;
  }
  console.info('Bookshop daily units by neighboring retailer (6 matched seeds)', means);
  expect(means.Novels).toBeLessThan(means.Toys);
  expect(means.Novels).toBeLessThan(means.Flowers);
});
