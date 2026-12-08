import { describe, expect, it } from 'vitest';
import { FACILITIES } from '../shared/validation/business';
import { MEMORY_LENGTH, regularsFor, residentName } from '../shared/economy/residentProfile';
import type { EconomyResponse, InitResponse } from '../shared/api/contracts';
import { MAX_POPULATION, NEW_FOR_SLICES, SLICES_PER_DAY, SLICE_MS, advance, neighborhoodOf, netOf, newEcoState, novelty, populationFor, residentTraits, simulateSlice, type SimBusiness } from '../shared/economy/sim';
import { createMemoryKv } from './adapters/memoryKv';
import { setFixtureBuildingOwner } from './testing/buildings';
import { createApi } from './app';
import type { RequestContext } from './ports/kv';

const offer = (over: Partial<SimBusiness['offers'][number]> = {}): SimBusiness['offers'][number] => ({
  id: 'drink',
  name: 'Coffee',
  mode: 'product',
  price: 9,
  priceRange: [6, 16],
  unitCost: 3,
  // What one kitchen makes in a day.
  dailyLimit: FACILITIES.kitchen.output,
  satisfies: { thirst: 0.7, rest: 0.15 },
  ...over,
});
const biz = (id: string, over: Partial<SimBusiness> = {}): SimBusiness => ({
  objectId: id,
  name: id,
  operatorId: `t2_${id}`,
  operatorName: id,
  x: 20,
  z: 20,
  attraction: 30,
  quality: 0.6,
  dailyUpkeep: 11,
  offers: [offer()],
  ...over,
});
it('charges the same two hours of wages on either side of midnight', () => {
  const day = SLICES_PER_DAY;
  const shift = day / 12;
  const staffed = biz('shop',{operatorId:'t2_staff',staff:1,dailyUpkeep:150});
  const wages = (start:number) => {
    const state = advance(newEcoState(start),7,[staffed],start+shift).state;
    return (state.yesterday?.shop?.upkeep ?? 0) + (state.today.shop?.upkeep ?? 0);
  };
  expect(wages(day/2)).toBe(12);
  expect(wages(day-shift/2)).toBe(12);
});

const runDay = (businesses: SimBusiness[], seed = 7) => advance(newEcoState(0), seed, businesses, SLICES_PER_DAY - 1);

describe('economy simulation', () => {
  it('keeps the same regulars identifiable when a neighboring shop opens', () => {
    const seed = 7;
    const names = Array.from({ length: MAX_POPULATION }, (_, id) => residentName(seed, id));
    expect(new Set(names).size).toBe(MAX_POPULATION);
    const original = biz('original', { offers: [offer({ dailyLimit: 5000 })] });
    const first = advance(newEcoState(0), seed, [original], 1400).state;
    const before = regularsFor(first.patronage!, original.objectId);
    expect(before.length).toBeGreaterThan(0);
    const neighbor = biz('neighbor', { x: original.x + 3, openedSlice: 1400, offers: original.offers });
    const next = advance(first, seed, [original, neighbor], 1900).state;
    const after = regularsFor(next.patronage!, original.objectId);
    expect(after.some(r => r.lastShop === neighbor.objectId && before.some(b => b.id === r.id))).toBe(true);
    expect(after.some(r => r.lastShop === original.objectId)).toBe(true);
    expect(Object.values(next.patronage!).every(visits => visits.length <= MEMORY_LENGTH)).toBe(true);
    expect(regularsFor(first.patronage!, original.objectId)).toEqual(before);
  });

  it('is deterministic and never settles the same slice twice', () => {
    const a = runDay([biz('cafe')]);
    const b = runDay([biz('cafe')]);
    expect(a.state).toEqual(b.state);
    expect(a.payouts).toEqual(b.payouts);
    const again = advance(a.state, 7, [biz('cafe')], SLICES_PER_DAY - 1);
    expect(again.slicesRun).toBe(0);
    expect(again.payouts).toEqual({});
  });

  it('money only comes from purchases, and the books add up', () => {
    const { state, payouts } = runDay([biz('cafe')]);
    const s = state.today.cafe;
    expect(s.sales).toBeGreaterThan(3);
    expect(s.revenue).toBe(s.sales * 9);
    expect(s.costs).toBe(s.sales * 3);
    expect(payouts.t2_cafe).toBe(s.revenue - s.costs);
    expect(s.visitors).toBeGreaterThanOrEqual(s.sales);
  });

  it('daily limits bound income however many residents there are', () => {
    const tiny = biz('cafe', { offers: [offer({ dailyLimit: 3 })], attraction: 100 });
    const { state } = runDay([tiny, biz('lm1', { offers: [], attraction: 100 }), biz('lm2', { offers: [], attraction: 100 })]);
    expect(state.today.cafe.sales).toBe(3);
  });

  it('a pricier offer sells less; a better place sells more', () => {
    // Summed over several seeds so one lucky day cannot decide it.
    const total = (a: Partial<SimBusiness>, b: Partial<SimBusiness>): [number, number] => {
      let x = 0;
      let y = 0;
      for (let seed = 1; seed <= 8; seed++) {
        const t = runDay([biz('cafe', a), biz('rival', b)], seed).state.today;
        x += t.cafe?.sales ?? 0;
        y += t.rival?.sales ?? 0;
      }
      return [x, y];
    };
    // Limits set out of reach here: this is about what people choose, not about what the kitchen can make.
    const [cheap, dear] = total({ offers: [offer({ price: 6, dailyLimit: 5000 })] }, { offers: [offer({ price: 16, dailyLimit: 5000 })] });
    // At the very top of the range a clear share of residents walks away.
    expect(dear).toBeLessThan(cheap * 0.75);
    expect(cheap).toBeGreaterThan(dear);
    const [good, poor] = total({ quality: 0.95, offers: [offer({ dailyLimit: 5000 })] }, { quality: 0.25, offers: [offer({ dailyLimit: 5000 })] });
    expect(good).toBeGreaterThan(poor);
  });

  it('a landmark next door brings a shop more customers than the same shop far from it', () => {
    const landmark = biz('tower', { offers: [], attraction: 90, x: 20, z: 20, operatorId: null });
    const near = biz('near', { x: 22, z: 20, attraction: 10, offers: [offer({ dailyLimit: 5000 })] });
    const far = biz('far', { x: 36, z: 36, attraction: 10, offers: [offer({ dailyLimit: 5000 })] });
    let nearSales = 0;
    let farSales = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const t = runDay([landmark, near, far], seed).state.today;
      nearSales += t.near?.sales ?? 0;
      farSales += t.far?.sales ?? 0;
    }
    expect(nearSales).toBeGreaterThan(farSales);
  });

  it('says how much a shop gains from its neighbours, and from which', () => {
    const statue = biz('statue', { name: 'Founder Statue', offers: [], attraction: 90, x: 20, z: 20, operatorId: null });
    const near = biz('near', { x: 22, z: 20 });
    const far = biz('far', { x: 36, z: 36 });
    const all = [statue, near, far];
    const a = neighborhoodOf(near, all);
    expect(a.points).toBeGreaterThan(10);
    expect(a.from[0].name).toBe('Founder Statue');
    expect(neighborhoodOf(far, all)).toEqual({ points: 0, from: [] });
    // Capped: a crowd of landmarks cannot push it past 30.
    const crowd = [near, ...Array.from({ length: 6 }, (_, i) => biz(`lm${i}`, { offers: [], attraction: 100, x: 21 + i * 0.3, z: 21 }))];
    expect(neighborhoodOf(near, crowd).points).toBe(30);
  });

  it('a luxury shop sells far fewer pieces than an everyday one, for takings in the same range', () => {
    // The same shop, once dealing in colas (scale 1) and once in computers (scale 14, prices 14 times higher).
    const sum = (o: Partial<SimBusiness['offers'][number]>): { sales: number; revenue: number } => {
      let sales = 0;
      let revenue = 0;
      for (let seed = 1; seed <= 10; seed++) {
        const t = runDay([biz('shop', { offers: [offer({ dailyLimit: 5000, ...o })] })], seed).state.today;
        sales += t.shop?.sales ?? 0;
        revenue += t.shop?.revenue ?? 0;
      }
      return { sales, revenue };
    };
    const cola = sum({ price: 9, priceRange: [6, 16], scale: 1 });
    const computer = sum({ price: 126, priceRange: [84, 224], scale: 14 });
    expect(computer.sales).toBeGreaterThan(0);
    expect(computer.sales).toBeLessThan(cola.sales / 5);
    // A big ticket does not turn into a money machine, nor into a shop nobody can afford.
    expect(computer.revenue).toBeGreaterThan(cola.revenue * 0.5);
    expect(computer.revenue).toBeLessThan(cola.revenue * 2.5);
  });

  it('a newly opened place draws the curious, and the effect wears off', () => {
    expect(novelty(biz('a', { openedSlice: 100 }), 100)).toBe(1);
    expect(novelty(biz('a', { openedSlice: 100 }), 100 + NEW_FOR_SLICES / 2)).toBeCloseTo(0.5);
    expect(novelty(biz('a', { openedSlice: 100 }), 100 + NEW_FOR_SLICES * 3)).toBe(0);
    expect(novelty(biz('a'), 100)).toBe(0);
    // Two identical shops; one opened today, the other long ago.
    let fresh = 0;
    let old = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const t = runDay([biz('fresh', { openedSlice: 0, offers: [offer({ dailyLimit: 5000 })] }), biz('old', { openedSlice: -NEW_FOR_SLICES * 5, offers: [offer({ dailyLimit: 5000 })] })], seed).state.today;
      fresh += t.fresh?.sales ?? 0;
      old += t.old?.sales ?? 0;
    }
    expect(fresh).toBeGreaterThan(old * 1.15);
  });

  it('landmarks are visited for free and pay nobody', () => {
    const { state, payouts } = runDay([biz('tower', { offers: [], attraction: 80, operatorId: 't2_owner' })]);
    expect(state.today.tower.visitors).toBeGreaterThan(0);
    expect(state.today.tower.revenue).toBe(0);
    expect(payouts).toEqual({});
  });

  it('upkeep is charged once at each day change and yesterday is kept', () => {
    const day1 = runDay([biz('cafe')]);
    const day2 = advance(day1.state, 7, [biz('cafe')], SLICES_PER_DAY * 2 - 1);
    expect(day2.state.day).toBe(1);
    expect(day2.state.yesterday?.cafe.sales).toBe(day1.state.today.cafe.sales);
    expect(day2.state.today.cafe.upkeep).toBe(11);
    const t = day2.state.today.cafe;
    expect(day2.payouts.t2_cafe).toBe(t.revenue - t.costs - 11);
    expect(netOf(t)).toBe(t.revenue - t.costs - 11);
  });

  it('catch-up is capped at one day, population follows what is built', () => {
    const r = advance(newEcoState(0), 7, [biz('cafe')], SLICES_PER_DAY * 10);
    expect(r.slicesRun).toBe(SLICES_PER_DAY);
    expect(populationFor([])).toBe(6);
    expect(populationFor([biz('a'), biz('b')])).toBeGreaterThan(populationFor([biz('a')]));
    expect(populationFor(Array.from({ length: 120 }, (_, i) => biz(`b${i}`, { attraction: 100 })))).toBe(MAX_POPULATION);
  });

  it('residents have lasting, differing tastes', () => {
    expect(residentTraits(5, 3)).toEqual(residentTraits(5, 3));
    expect(residentTraits(5, 3).weights).not.toEqual(residentTraits(5, 4).weights);
    expect(simulateSlice(1, 1, 0, [biz('cafe')], {}).visits).toEqual([]);
  });
});

describe('economy API', () => {
  it('pays the operator for the time that passed, once, even with concurrent requests', async () => {
    const kv = createMemoryKv();
    // Start at the beginning of a day so the six hours below stay inside it.
    let now = SLICES_PER_DAY * 1400 * SLICE_MS;
    const api = createApi({ kv, now: () => now, getContext: (): RequestContext => ({ postId: 't3_eco', userId: 't2_alice', username: 'alice', subredditName: 's' }) });
    const post = (path: string, body: unknown) => api.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const init = (await (await api.request('/init')).json()) as InitResponse;
    expect(init.economy.population).toBeGreaterThanOrEqual(6);
    expect(init.economy.places.some((p) => p.name === 'Lighthouse')).toBe(true);
    const cafe = init.island.objects.find((o) => o.assetId === 'builtin:cafe');
    if (!cafe) throw new Error('no cafe');
    await setFixtureBuildingOwner(kv, init.island.id, cafe.id, 't2_alice');
    await post('/business/facility', { objectId: cafe.id, kind: 'kitchen', delta: 1 });
    await post('/business/facility', { objectId: cafe.id, kind: 'seating', delta: 1 });
    await post('/business/validate', { objectId: cafe.id, description: 'coffee and cake' });
    const before = ((await (await api.request('/economy')).json()) as EconomyResponse).wallet?.balance ?? 0;

    // Twelve hours later, several viewers open the island at once.
    now += 360 * SLICE_MS;
    const results = (await Promise.all(Array.from({ length: 5 }, async () => (await api.request('/economy')).json()))) as EconomyResponse[];
    const after = ((await (await api.request('/economy')).json()) as EconomyResponse);
    const place = after.economy.places.find((p) => p.objectId === cafe.id);
    expect(place?.licensed).toBe(true);
    expect(place?.salesToday ?? 0).toBeGreaterThan(0);
    expect(place?.recentSales.length).toBe(Math.min(place!.salesToday, 6));
    expect(place?.recentSales.every(s => s.price > 0 && s.at <= now && /coffee|cake/i.test(s.name))).toBe(true);
    expect(place?.operatorName).toBe('alice');
    // The wallet grew by exactly the cafe's takings (no upkeep yet: same day), not five times that.
    const gained = (after.wallet?.balance ?? 0) - before;
    expect(gained).toBeGreaterThan(0);
    expect(gained).toBe(place ? place.netToday : -1);
    expect(results.length).toBe(5);
    expect(after.economy.recent.length).toBeGreaterThan(0);

    // Asking again in the same slice changes nothing.
    const again = (await (await api.request('/economy')).json()) as EconomyResponse;
    expect(again.wallet?.balance).toBe(after.wallet?.balance);
  });
});
