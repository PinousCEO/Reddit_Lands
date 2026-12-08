import { expect, it } from 'vitest';
import { registerAssets } from '../shared/assets/catalog';
import { makeCustomAsset, mockGenerate } from '../shared/assets/custom';
import { appraiseLand, competitionOf, localMarkets } from '../shared/economy/district';
import { advance, newEcoState, SLICES_PER_DAY, type SimBusiness } from '../shared/economy/sim';
import { wordOfMouth } from '../shared/economy/feedback';
import { chatterLine, visitLine } from '../shared/economy/chatter';
import { NEEDS } from '../shared/model/models';
import { mockInterpreter } from '../shared/validation/business';
import { createGrid, encodeGrid, setTile, Terrain } from '../shared/world/terrain';
import { createMemoryKv } from './adapters/memoryKv';
import { validateBusiness } from './services/businessService';
import { collectBusinesses, districtPlaces } from './services/ecoService';
import { createIsland, storeIsland } from './services/islandService';

const SEEDS = [1, 13, 24, 56, 78, 112, 196, 411];

const layout = async (neighbor: string, far: boolean, waterfront = false, cutoff = false) => {
  const kv = createMemoryKv();
  const asset = (id: string, prompt: string, footprint: [number, number]) =>
    makeCustomAsset(id, 'building', mockGenerate(prompt, 'building'), { prompt, creatorId: 'u', creatorName: 'u', footprint });
  const vending = asset('custom:district-machine', 'Coke Vending Machine', [1, 1]);
  const cafe = asset('custom:district-cafe', 'a cafe selling coffee and tea', [3, 5]);
  registerAssets([vending, cafe]);
  const grid = createGrid(42, 35, Terrain.Grass);
  for (let x = 0; x < 42; x++) setTile(grid, x, 20, Terrain.Road);
  if (waterfront) for (let x = 12; x < 18; x++) for (let y = 10; y < 15; y++) setTile(grid, x, y, Terrain.Sea);
  if (cutoff) for (let y = 0; y < 35; y++) setTile(grid, 20, y, Terrain.Sea);
  const object = (id: string, assetId: string, x: number, z: number) => ({ id, assetId, x, z, rot: 0, scale: 1, owner: 'u' });
  const partner = object('partner', neighbor === 'tower' ? 'builtin:lighthouse' : cafe.id, far ? 32.5 : 14.5, 17.5);
  const island = { ...createIsland('t3_matrix', 0), grid: encodeGrid(grid),
    objects: [object('homes', 'builtin:townhouse', 23.5, 19), object('machine', vending.id, 17.5, 19.5), ...(neighbor ? [partner] : [])] };
  await storeIsland(kv, island);
  const license = async (objectId: string, description: string) => {
    const result = await validateBusiness(kv, mockInterpreter, island, { id: 'u', name: 'u' }, { objectId, description }, () => 0);
    expect(result.ok && result.business.report.approved.length > 0, description).toBe(true);
  };
  await license('machine', 'Coke Vending Machine');
  if (neighbor && neighbor !== 'tower') await license('partner', neighbor);
  return { businesses: await collectBusinesses(kv, island), land: await districtPlaces(kv, island, 0), vending, cafe };
};

const mean = (businesses: SimBusiness[], objectId: string) => {
  let units = 0;
  let revenue = 0;
  for (const seed of SEEDS) {
    const result = advance(newEcoState(0), seed, businesses, SLICES_PER_DAY - 1);
    const stats = result.state.today[objectId];
    units += stats?.sales ?? 0;
    revenue += stats?.revenue ?? 0;
  }
  return { units: units / SEEDS.length, revenue: revenue / SEEDS.length };
};

it('compares the same 1×1 machine with licensed 3×5 neighbors on the same street', async () => {
  const near = await layout('coffee and tea', false);
  expect(near.vending.footprint).toEqual([1, 1]);
  expect(near.cafe.footprint).toEqual([3, 5]);
  const cafe = mean(near.businesses, 'machine');
  const results: Record<string, ReturnType<typeof mean>> = { cafeNear: cafe };
  for (const [name, type, far] of [
    ['restaurantNear', 'a noodle restaurant', false], ['restaurantFar', 'a noodle restaurant', true],
    ['museumNear', 'art museum with tickets', false], ['towerNear', 'tower', false], ['towerFar', 'tower', true],
    ['cafeFar', 'coffee and tea', true], ['alone', '', false],
  ] as const) results[name] = mean((await layout(type, far)).businesses, 'machine');
  console.log('1×1 machine mean units / gross Coins per day, 8 seeds', results);
  expect(cafe.revenue).toBeLessThan(results.restaurantNear.revenue * 0.8);
  expect(cafe.revenue).toBeLessThan(results.museumNear.revenue * 0.8);
  expect(cafe.revenue).toBeLessThan(results.cafeFar.revenue);
  expect(results.restaurantNear.revenue).toBeGreaterThan(results.restaurantFar.revenue);
  expect(results.towerNear.revenue).toBeGreaterThan(results.towerFar.revenue);
  expect(results.restaurantNear.revenue).toBeGreaterThan(results.alone.revenue);
  const machine = near.businesses.find(b => b.objectId === 'machine')!;
  const partner = near.businesses.find(b => b.objectId === 'partner')!;
  const market = localMarkets(near.businesses, null)[near.businesses.indexOf(machine)].offers[0];
  expect(competitionOf(market, {})).toBeGreaterThan(0);
  const sold = Object.fromEntries(partner.offers.map(o => [o.id, o.dailyLimit]));
  expect(competitionOf(market, { partner: { visitors: 500, sales: 500, costs: 0, revenue: 0, upkeep: 0, sold } })).toBe(0);
});

it('a shop cannot multiply local demand by listing the same drink several times', async () => {
  const { businesses } = await layout('coffee and tea', false);
  const shop = businesses.find(b => b.objectId === 'partner')!;
  const drinks = (count: number) => businesses.map(b => b === shop
    ? { ...b, offers: Array.from({ length: count }, (_, i) => ({ ...b.offers[0], id: 'coffee-' + i, dailyLimit: 5000 })) }
    : b);
  const single = mean(drinks(1), shop.objectId).units;
  const duplicates = mean(drinks(5), shop.objectId).units;
  expect(single).toBeGreaterThan(0);
  expect(duplicates).toBeLessThan(single * 1.25);
  expect(duplicates).toBeGreaterThan(single * 0.75);
});

it('changes same-day sales when earlier trips reach an adjacent street, without changing residents, inventory or prices', async () => {
  const { businesses } = await layout('tower', false);
  const receipts = (visits: number) => SEEDS.reduce((sum, seed) => {
    const start = { ...newEcoState(900), today: {
      partner: { visitors: visits, sales: 0, costs: 0, revenue: 0, upkeep: 0, sold: {} },
    } };
    return sum + (advance(start, seed, businesses, 1500).state.today.machine?.revenue ?? 0);
  }, 0) / SEEDS.length;
  const quiet = receipts(0);
  const busy = receipts(320);
  console.log('Machine receipts in five hours with zero / 320 earlier neighboring visits', quiet, busy);
  expect(busy).toBeGreaterThan(quiet);
});

it('compares waterfront cafes, inns, sightseeing, and walkability with identical lots and prices', async () => {
  for (const type of ['a cafe with coffee', 'a small inn with rooms', 'an observation deck with tickets']) {
    const inland = mean((await layout(type, false)).businesses, 'partner');
    const scenic = mean((await layout(type, false, true)).businesses, 'partner');
    console.log(type, 'inland / waterfront gross', inland.revenue, scenic.revenue);
    expect(scenic.revenue).toBeGreaterThan(inland.revenue);
  }
  const isolated = await layout('souvenir shop', false, false, true);
  expect(mean(isolated.businesses, 'partner').units).toBe(0);
  expect(mean(isolated.businesses, 'machine').units).toBe(0);
});

it('appraises the same size parcel using distance, newly built destinations and actual local visits', async () => {
  const { land } = await layout('tower', false);
  const rect = { x0: 15, y0: 21, w: 2, d: 2 };
  const quiet = appraiseLand(rect, [], 200);
  const developed = appraiseLand(rect, land, 200);
  const busy = appraiseLand(rect, land.map(p => ({ ...p, visits: 200 })), 200);
  expect(quiet).toBe(800);
  expect(developed).toBeGreaterThan(quiet);
  expect(busy).toBeGreaterThan(developed);
  expect(appraiseLand({ ...rect, x0: 36 }, land, 200)).toBe(quiet);
  expect(appraiseLand({ ...rect, w: 1 }, land, 200) + appraiseLand({ ...rect, x0: 16, w: 1 }, land, 200)).toBe(developed);
  console.log('2×2 parcel empty / developed / busy', quiet, developed, busy);
});

it('records missed purchases, shows the real reason and uses local recommendations on the next shopping decision', async () => {
  const { businesses } = await layout('coffee and tea', false);
  const machine = businesses.find(b => b.objectId === 'machine')!;
  const counter: SimBusiness = { ...machine, name: 'Second counter', objectId: 'counter', x: machine.x + 1 };
  const stats = { visitors: 0, sales: 0, costs: 0, revenue: 0, upkeep: 0, sold: {} };
  const totals = { liked: 0, disliked: 0 };
  for (const seed of SEEDS) {
    const state = newEcoState(0);
    state.yesterday = { machine: { ...stats, feedback: { value: 100 } }, counter: { ...stats, feedback: { price: 100 } } };
    const liked = advance(state, seed, [machine, counter], 480);
    totals.liked += liked.state.today.machine?.sales ?? 0;
    const reversed = { ...state, yesterday: { machine: state.yesterday.counter, counter: state.yesterday.machine } };
    totals.disliked += advance(reversed, seed, [machine, counter], 480).state.today.machine?.sales ?? 0;
  }
  console.log('Same machine, first four hours across eight seeds, positive / negative previous reviews', totals);
  expect(totals.liked).toBeGreaterThan(totals.disliked);
  expect(wordOfMouth({ substitute: 300, satisfied: 300 }, undefined, 0)).toBe(0);
  expect(wordOfMouth({ soldOut: 500 }, undefined, 0)).toBeGreaterThan(-0.12);
  expect(wordOfMouth({}, { price: 30 }, 1)).toBe(0);

  const closed = { ...machine, attraction: 1, offers: machine.offers.map(o => ({ ...o, dailyLimit: 0 })) };
  const refusals = advance(newEcoState(0), 17, [closed], SLICES_PER_DAY - 1).state;
  expect(refusals.today.machine.sales).toBe(0);
  expect(refusals.today.machine.visitors).toBe(0);
  expect(refusals.today.machine.feedback?.soldOut).toBeGreaterThan(0);
  expect(refusals.recent.every(v => v.reason === 'soldOut' && v.stayedHome)).toBe(true);
  expect(visitLine('soldOut', machine.name, null, 0, undefined)).toMatch(/sold out/i);
  expect(chatterLine({ place: { label: 'Corner shop', attraction: 25, quality: 0.5, isNew: false, licensed: true,
    offers: [{ name: 'Cola', price: 4, dear: 0.5, soldOut: false, free: false }], feedback: [{ reason: 'soldOut', count: 4 }] },
    mode: 'walk', hour: 12 }, 3)).toMatch(/I heard.*sold out/i);

  const unaffordable = { ...closed, offers: machine.offers.map(o => ({ ...o, price: 990 })) };
  const skipped = advance(newEcoState(0), 17, [unaffordable], SLICES_PER_DAY - 1).state;
  expect(skipped.today.machine.feedback?.budget).toBeGreaterThan(0);
  expect(skipped.today.machine.feedback?.price ?? 0).toBe(0);
  const normal = advance(newEcoState(0), 17, businesses, 500).state;
  const split = advance(advance(newEcoState(0), 17, businesses, 185).state, 17, businesses, 500).state;
  expect(split).toEqual(normal);
});

it('preserves drink satiety across a meal and attributes the books across a store transfer', async () => {
  const { businesses } = await layout('a noodle restaurant', false);
  const machine = businesses.find(b => b.objectId === 'machine')!;
  const shop = businesses.find(b => b.objectId === 'partner')!;
  const firstOwner = { ...shop, operatorId: 'owner-a' };
  const secondOwner = { ...shop, operatorId: 'owner-b' };
  const state = newEcoState(0);
  state.sated = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [i, [NEEDS.indexOf('thirst'), 0] as [number, number]]));
  const first = advance(state, 17, [firstOwner], 220);
  expect(first.state.today.partner.sales).toBeGreaterThan(0);
  const diners = Object.values(first.state.meals ?? {}).filter(meal => meal.hunger !== undefined);
  expect(diners.length).toBeGreaterThan(0);
  expect(diners.every(meal => meal.thirst === 0)).toBe(true);
  expect(first.state.sated).toBeUndefined();
  const second = advance(first.state, 17, [secondOwner], 640);
  expect(second.state.ownerBooks?.['owner-a']).toEqual(first.state.ownerBooks?.['owner-a']);
  expect(first.state.ownerBooks?.['owner-a'].visitors).toBe(first.state.today.partner.visitors);
  expect(second.state.ownerBooks?.['owner-b'].sales).toBe(second.state.today.partner.sales - first.state.today.partner.sales);
  const closed = advance(second.state, 17, [secondOwner], 2880).state.yesterdayOwnerBooks!;
  expect(closed['owner-a'].sales).toBe(first.state.today.partner.sales);
  expect(closed['owner-a'].visitors).toBe(first.state.today.partner.visitors);
  expect(second.state.ownerBooks?.['owner-b'].revenue).toBe(second.state.today.partner.revenue - first.state.today.partner.revenue);
  expect(Object.values(second.state.meals ?? {}).every(meal => meal.thirst === undefined)).toBe(true);

  let freshlyDrank = 0;
  let unfed = 0;
  for (const seed of SEEDS) {
    freshlyDrank += advance(state, seed, [machine], 120).state.today.machine?.sales ?? 0;
    unfed += advance(newEcoState(0), seed, [machine], 120).state.today.machine?.sales ?? 0;
  }
  expect(freshlyDrank).toBeLessThan(unfed);
});
