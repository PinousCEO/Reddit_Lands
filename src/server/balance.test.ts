import { describe, expect, it } from 'vitest';
import type { BusinessResponse, EconomyResponse, InitResponse } from '../shared/api/contracts';
import { GAME_CONFIG as gameConfig } from '../shared/config/gameConfig';
import { getBuiltinAsset } from '../shared/assets/catalog';
import { SLICES_PER_DAY, SLICE_MS, advance, netOf, newEcoState, populationFor, type SimBusiness } from '../shared/economy/sim';
import { LAND_PRICE } from '../shared/world/land';
import { createMemoryKv } from './adapters/memoryKv';
import { setFixtureBuildingOwner } from './testing/buildings';
import { createApi } from './app';
import type { RequestContext } from './ports/kv';
import { dailyAmount } from './services/dailyService';

/**
 * The economy as a whole, measured through the real API on the real starting
 * island: what a shop takes in over a day next to what buildings and land
 * cost, whether the price a player sets matters, and whether an island that
 * grows stays worth building on. These are the numbers the game is tuned to.
 */

type Place = EconomyResponse['economy']['places'][number];
type Shop = { asset: string; text: string; at?: 'min' | 'max' };
type DayResult = { places: Place[]; population: number; byAsset: (asset: string) => Place; soldOutAt: Record<string, number | null> };

const DAY_START = SLICES_PER_DAY * 1400 * SLICE_MS;

/** Opens the given shops on a fresh island (each by its own player) and runs one whole day. */
const runDay = async (shops: Shop[], post = 't3_balance', steps = 96): Promise<DayResult> => {
  const kv = createMemoryKv();
  let now = DAY_START;
  let user = 'u0';
  const api = createApi({ kv, now: () => now, getContext: (): RequestContext => ({ postId: post, userId: `t2_${user}`, username: user, subredditName: 's' }) });
  const send = async <T>(path: string, body: unknown): Promise<T> => (await (await api.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json()) as T;
  const init = (await (await api.request('/init')).json()) as InitResponse;
  const used = new Set<string>();
  const ids = new Map<string, string>();
  for (const [i, shop] of shops.entries()) {
    user = `u${i}`;
    const obj = init.island.objects.find((o) => o.assetId === shop.asset && !used.has(o.id));
    if (!obj) throw new Error(`no free ${shop.asset} on the island`);
    await setFixtureBuildingOwner(kv, init.island.id, obj.id, `t2_${user}`);
    used.add(obj.id);
    ids.set(`${shop.asset}#${i}`, obj.id);
    const r = await send<BusinessResponse>('/business/validate', { objectId: obj.id, description: shop.text });
    const approved = r.business?.report.approved ?? [];
    if (approved.length === 0) throw new Error(`"${shop.text}" in ${shop.asset} was not approved`);
    if (shop.at) for (const o of approved) await send('/business/price', { objectId: obj.id, offerId: o.id, price: shop.at === 'min' ? o.priceRange[0] : o.priceRange[1] });
  }
  user = 'u0';
  // Walk through the day in quarters of an hour and note when a shop has nothing left to sell.
  const soldOutAt: Record<string, number | null> = {};
  let last: EconomyResponse | null = null;
  const prev = new Map<string, number>();
  for (let s = 1; s <= steps; s++) {
    now = DAY_START + Math.floor(((SLICES_PER_DAY - 1) * s) / steps) * SLICE_MS;
    last = (await (await api.request('/economy')).json()) as EconomyResponse;
    for (const p of last.economy.places) {
      if (!p.licensed) continue;
      if ((prev.get(p.objectId) ?? -1) !== p.salesToday) soldOutAt[p.objectId] = s / steps;
      prev.set(p.objectId, p.salesToday);
    }
  }
  if (!last) throw new Error('no economy');
  const places = last.economy.places;
  return {
    places,
    population: last.economy.population,
    soldOutAt,
    byAsset: (asset) => {
      const i = shops.findIndex((s) => s.asset === asset);
      const p = places.find((x) => x.objectId === ids.get(`${asset}#${i}`));
      if (!p) throw new Error(`no place for ${asset}`);
      return p;
    },
  };
};

const cost = (id: string): number => getBuiltinAsset(id)?.cost ?? 0;
const CAFE: Shop = { asset: 'builtin:cafe', text: 'coffee and cake' };
const ROW: Shop[] = [CAFE, { asset: 'builtin:bakery', text: 'a bakery selling bread' }, { asset: 'builtin:townhouse', text: 'a souvenir shop' }, { asset: 'builtin:cottage', text: 'a flower shop' }, { asset: 'builtin:cottage', text: 'a toy store' }];

describe('balance: a day of business next to what things cost', () => {
  it('a lone starter cafe is busy all day and earns about a building every day or two', async () => {
    const r = await runDay([CAFE]);
    const c = r.byAsset('builtin:cafe');
    // Somebody comes by every few minutes, from morning to night: it never sells out early and sits empty.
    expect(c.visitorsToday).toBeGreaterThan(300);
    expect(c.visitorsToday).toBeLessThan(900);
    expect(r.soldOutAt[c.objectId] ?? 0).toBeGreaterThan(0.9);
    // What it clears in a day, next to what things cost.
    expect(c.netToday).toBeGreaterThan(1500);
    expect(c.netToday).toBeLessThan(4000);
    const daysFor = (coins: number): number => coins / c.netToday;
    expect(daysFor(cost('builtin:cafe'))).toBeGreaterThan(0.5);
    expect(daysFor(cost('builtin:cafe'))).toBeLessThan(2.5);
    expect(daysFor(25 * LAND_PRICE)).toBeGreaterThan(1);
    expect(daysFor(25 * LAND_PRICE)).toBeLessThan(4);
    expect(daysFor(cost('builtin:lighthouse'))).toBeGreaterThan(2);
    // The daily gift matters next to a day of trade without replacing it.
    expect(dailyAmount(1) / c.netToday).toBeGreaterThan(0.1);
    expect(dailyAmount(6) / c.netToday).toBeLessThan(0.6);
    // A newcomer can afford land-free building right away: the cheapest house, and a cafe.
    expect(cost('builtin:cottage') + cost('builtin:cafe')).toBeLessThanOrEqual(gameConfig.wallet.startingCoins);
  });

  it('the price a player sets decides how much sells, and the best price is not an extreme', async () => {
    const usual = (await runDay([CAFE])).byAsset('builtin:cafe');
    const cheap = (await runDay([{ ...CAFE, at: 'min' }])).byAsset('builtin:cafe');
    const dear = (await runDay([{ ...CAFE, at: 'max' }])).byAsset('builtin:cafe');
    expect(cheap.salesToday).toBeGreaterThan(usual.salesToday * 1.4);
    expect(dear.salesToday).toBeLessThan(usual.salesToday * 0.6);
    expect(dear.salesToday).toBeGreaterThan(0);
    // Giving it away earns little; squeezing every customer earns less than a fair price.
    expect(usual.netToday).toBeGreaterThan(cheap.netToday * 2);
    expect(usual.netToday).toBeGreaterThan(dear.netToday);
  });

  it('an island that grows stays worth building on: nobody takes all the customers', async () => {
    const posts = ['t3_balance', 't3_balance2', 't3_balance3', 't3_balance4', 't3_balance5'];
    const samples = await Promise.all(posts.map(async post => ({
      lone: (await runDay([CAFE], post, 1)).byAsset('builtin:cafe'),
      shops: (await runDay(ROW, post, 1)).places.filter(p => p.licensed),
    })));
    const loneNet = samples.reduce((sum, s) => sum + s.lone.netToday, 0) / samples.length;
    const shops = samples[0].shops.map(p => {
      const matches = samples.map(s => s.shops.find(other => other.operatorId === p.operatorId)!);
      return { ...p, netToday: matches.reduce((sum, other) => sum + other.netToday, 0) / matches.length,
        salesToday: matches.reduce((sum, other) => sum + other.salesToday, 0) / matches.length };
    });
    console.log('Starting shops, five islands, mean net', shops.map(p => [p.label, p.netToday]));
    expect(shops).toHaveLength(5);
    const total = shops.reduce((s, p) => s + p.netToday, 0);
    expect(total).toBeGreaterThan(loneNet * 1.8);
    // The first shop is not ruined by four neighbours, and the smallest of them still makes a living.
    expect(shops.find(p => p.operatorId === 't2_u0')?.netToday).toBeGreaterThan(loneNet * 0.7);
    // (The bakery sells only bread, right beside a cafe that sells cake: they share the same hungry customers,
    // so it is the weakest here. It still clears several times its upkeep.)
    for (const p of shops) expect(p.netToday, p.label ?? p.name).toBeGreaterThan(350);
    for (const p of shops) expect(p.salesToday / shops.reduce((s, x) => s + x.salesToday, 0), p.label ?? p.name).toBeLessThan(0.6);
  });

  it('no kind of business is the obvious money-maker, or a trap', async () => {
    const meanNet = async (shop: Shop) => {
      const posts = ['t3_balance', 't3_balance2', 't3_balance3', 't3_balance4', 't3_balance5'];
      const runs = await Promise.all(posts.map(post => runDay([shop], post, 1)));
      return runs.reduce((sum, run) => sum + run.byAsset(shop.asset).netToday, 0) / posts.length;
    };
    const cafe = await meanNet(CAFE);
    const results: { text: string; net: number }[] = [];
    for (const text of ['a souvenir shop', 'a potato stand', 'a noodle restaurant', 'a small inn with rooms', 'an art gallery', 'a pet shop', 'an electronics store selling computers']) {
      const net = await meanNet({ asset: 'builtin:cafe', text });
      results.push({ text, net });
      console.log(text, 'five islands mean net', net, 'relative to cafe', (net / cafe).toFixed(2));
    }
    for (const { text, net } of results) {
      expect(net, text).toBeGreaterThan(cafe * 0.45);
      expect(net, text).toBeLessThan(cafe * 1.8);
    }
  }, 30000);
});

describe('balance: neighbors with the premises held constant', () => {
  const MACHINE: Shop = { asset: 'builtin:bakery', text: 'a cola vending machine' };
  const machineBeside = async (text: string): Promise<{ machine: Place; other: Place }> => {
    // Three islands, so one island's calendar (a market day, rain) does not decide it.
    let sales = 0;
    let net = 0;
    let oSales = 0;
    let oNet = 0;
    let last: DayResult | null = null;
    for (const post of ['t3_next_a', 't3_next_b', 't3_next_c']) {
      last = await runDay([{ asset: 'builtin:cafe', text }, MACHINE], post);
      sales += last.byAsset('builtin:bakery').salesToday;
      net += last.byAsset('builtin:bakery').netToday;
      oSales += last.byAsset('builtin:cafe').salesToday;
      oNet += last.byAsset('builtin:cafe').netToday;
    }
    if (!last) throw new Error('no day');
    return { machine: { ...last.byAsset('builtin:bakery'), salesToday: Math.round(sales / 3), netToday: Math.round(net / 3) }, other: { ...last.byAsset('builtin:cafe'), salesToday: Math.round(oSales / 3), netToday: Math.round(oNet / 3) } };
  };

  it('the same bottled-drink counter competes with a café and complements restaurants and museums', async () => {
    const alone = (await runDay([MACHINE])).byAsset('builtin:bakery');
    const cafe = await machineBeside('coffee and tea');
    const restaurant = await machineBeside('a noodle restaurant');
    const museum = await machineBeside('an art gallery');
    console.log(`fixed-premises cola counter alone: ${alone.salesToday} sold, sells ${alone.offers.map((o) => `${o.name} ${o.price}`).join(', ')}`);
    for (const [name, r] of [['cafe', cafe], ['restaurant', restaurant], ['museum', museum]] as const) console.log(`  beside a ${name}: machine ${r.machine.salesToday} sold (net ${r.machine.netToday}); the ${name} ${r.other.salesToday} sold (net ${r.other.netToday})`);
    // Thirst is met once: the cafe and the machine share the same customers.
    expect(cafe.machine.salesToday).toBeLessThan(restaurant.machine.salesToday * 0.7);
    expect(cafe.machine.salesToday).toBeLessThan(museum.machine.salesToday * 0.7);
    // Next to something that meets another need, the machine does about as well as on its own.
    expect(restaurant.machine.salesToday).toBeGreaterThan(alone.salesToday * 0.7);
    expect(museum.machine.salesToday).toBeGreaterThan(alone.salesToday * 0.7);
  }, 60_000);
});

describe('balance: a crowded island', () => {
  /** A town of n ordinary shops of mixed kinds, spread over the island, simulated for one calm-ish day. */
  const town = (n: number): SimBusiness[] =>
    Array.from({ length: n }, (_, i) => {
      const kinds = [
        { id: 'drink', name: 'Coffee', price: 12, priceRange: [6, 19] as [number, number], unitCost: 5, satisfies: { thirst: 0.7, rest: 0.15 } },
        { id: 'grocery', name: 'Potatoes', price: 11, priceRange: [5, 16] as [number, number], unitCost: 4, satisfies: { hunger: 0.55, thirst: 0.2 } },
        { id: 'goods', name: 'Souvenirs', price: 12, priceRange: [6, 18] as [number, number], unitCost: 5, satisfies: { luxury: 0.5, art: 0.2, fun: 0.15 } },
        { id: 'meal', name: 'Noodles', price: 15, priceRange: [7, 22] as [number, number], unitCost: 5, satisfies: { hunger: 0.8, social: 0.2 } },
      ];
      return {
        objectId: `s${i}`,
        name: `Shop ${i}`,
        operatorId: `t2_o${i}`,
        operatorName: `o${i}`,
        x: 6 + ((i * 7) % 28),
        z: 6 + ((i * 11) % 28),
        attraction: 22 + ((i * 5) % 20),
        quality: 0.5 + ((i * 3) % 4) * 0.08,
        dailyUpkeep: 110,
        offers: [{ ...kinds[i % kinds.length], mode: 'product' as const, dailyLimit: 600 }],
      };
    });
  const day = (n: number): { perShop: number[]; total: number; ms: number; population: number } => {
    const shops = town(n);
    const t0 = Date.now();
    // Average three seeds so one island's calendar (a festival, a rainy day) does not decide the result.
    const perShop = shops.map(() => 0);
    for (const seed of [11, 22, 33]) {
      const r = advance(newEcoState(0), seed, shops, SLICES_PER_DAY - 1);
      shops.forEach((b, i) => (perShop[i] += netOf(r.state.today[b.objectId]) / 3));
    }
    return { perShop, total: perShop.reduce((a, b) => a + b, 0), ms: (Date.now() - t0) / 3, population: populationFor(shops) };
  };

  it('thirty and sixty shops: everyone still makes a living, and a day is simulated well inside a request', () => {
    const one = day(1);
    const ten = day(10);
    const thirty = day(30);
    const sixty = day(60);
    for (const [n, d] of [[1, one], [10, ten], [30, thirty], [60, sixty]] as const) {
      const sorted = [...d.perShop].sort((a, b) => a - b);
      console.log(`${n} shops: population ${d.population}, total ${Math.round(d.total)}, per shop min ${Math.round(sorted[0])} median ${Math.round(sorted[Math.floor(sorted.length / 2)])} max ${Math.round(sorted[sorted.length - 1])}, ${Math.round(d.ms)} ms a day`);
    }
    // The island's whole income keeps growing with every shop added.
    expect(ten.total).toBeGreaterThan(one.total * 3);
    expect(thirty.total).toBeGreaterThan(ten.total * 1.8);
    expect(sixty.total).toBeGreaterThan(thirty.total * 1.3);
    // A shop in a town of sixty earns what the same kind of shop earns in a town of ten: growth is not punished.
    const median = (v: number[]): number => [...v].sort((x, y) => x - y)[Math.floor(v.length / 2)];
    expect(median(thirty.perShop)).toBeGreaterThan(median(ten.perShop) * 0.8);
    expect(median(sixty.perShop)).toBeGreaterThan(median(ten.perShop) * 0.8);
    // Nobody is squeezed out: even the weakest (one item, low quality, out of the way) clears its upkeep.
    expect(Math.min(...thirty.perShop)).toBeGreaterThan(110 * 1.5);
    expect(Math.min(...sixty.perShop)).toBeGreaterThan(110 * 1.5);
    // A whole day of catching up (the most one request ever does) stays far below the 30 s limit.
    expect(sixty.ms).toBeLessThan(10000);
    // Twelve simulated days of up to sixty shops: give it room when the other test files run beside it.
  }, 60_000);
});
