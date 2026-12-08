import { describe, expect, it } from 'vitest';
import type { ApiError, BusinessResponse, CreateAssetResponse, EconomyResponse, InitResponse, LoanResponse, MarketResponse, ReportResponse } from '../shared/api/contracts';
import { ISLAND_EVENTS, SLICES_PER_DAY, SLICE_MS, eventFor } from '../shared/economy/sim';
import { STAFF, STOCK, batchCost, batchUnits, maxFloorsFor, upgradeCost } from '../shared/validation/business';
import { STOREY_HEIGHT, measureBlueprint, raiseBlueprint } from '../shared/assets/blueprint';
import { getBuiltinAsset } from '../shared/assets/catalog';
import { createMemoryKv } from './adapters/memoryKv';
import { setFixtureBuildingOwner } from './testing/buildings';
import { createApi } from './app';
import type { RequestContext } from './ports/kv';
import { withLock } from './services/lock';
import { LOAN } from './services/loanService';
import { REPORTS_TO_HIDE } from './services/moderationService';
import { earn, getOrCreateWallet, spend } from './services/walletService';

/** Reports and hiding, concurrency, renovation, staff, island days, ranking and loans, through the real API. */

const DAY_START = SLICES_PER_DAY * 1400 * SLICE_MS;

const world = (post = 't3_tycoon') => {
  const kv = createMemoryKv();
  const clock = { now: DAY_START };
  let user = 'alice';
  const api = createApi({ kv, now: () => clock.now, getContext: (): RequestContext => ({ postId: post, userId: `t2_${user}`, username: user, subredditName: 's' }) });
  const as = (name: string): void => {
    user = name;
  };
  const get = async <T>(path: string): Promise<T> => (await (await api.request(path)).json()) as T;
  const post_ = async <T>(path: string, body: unknown): Promise<{ status: number; body: T }> => {
    const res = await api.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as T };
  };
  return { kv, clock, as, get, post: post_ };
};

/** Opens the island's cafe as alice's coffee shop and returns its object id. */
const openCafe = async (w: ReturnType<typeof world>): Promise<string> => {
  const init = await w.get<InitResponse>('/init');
  const cafe = init.island.objects.find((o) => o.assetId === 'builtin:cafe');
  if (!cafe) throw new Error('no cafe');
  await setFixtureBuildingOwner(w.kv, init.island.id, cafe.id, 't2_alice');
  const r = await w.post<BusinessResponse>('/business/validate', { objectId: cafe.id, description: 'coffee and cake' });
  expect(r.status).toBe(200);
  return cafe.id;
};

describe('daily Studio and island activity', () => {
  it('issues one basic design even at zero Gold, and renews it on the next UTC day', async () => {
    const w = world();
    await w.kv.set('gold:t2_alice', '0');
    const design = { prompt: 'a school', footprint: [3, 3], daily: true };
    expect((await w.post('/assets/create', { ...design, footprint: [4, 3] })).status).toBe(400);
    const attempts = await Promise.all([w.post('/assets/create', design), w.post('/assets/create', design)]);
    expect(attempts.map(r => r.status).sort()).toEqual([200, 403]);
    const init = await w.get<InitResponse>('/init');
    expect(init.gold?.balance).toBe(0);
    expect(init.owned).toHaveLength(1);
    w.clock.now += 86_400_000;
    expect((await w.get<InitResponse>('/init?preview=1')).daily).toBeUndefined();
    expect((await w.get<InitResponse>('/init')).daily?.amount).toBeGreaterThan(0);
    expect((await w.post<CreateAssetResponse>('/assets/create', design)).body.charged).toBe(0);
  });

  it('resumes with the unpaid neighbor when the first receipt has committed', async () => {
    const w = world();
    const key = 'eco-payout:t3_tycoon';
    const alice = (await w.get<InitResponse>('/init')).wallet!.balance;
    w.as('bob');
    const bob = (await w.get<InitResponse>('/init')).wallet!.balance;
    await w.kv.set(key, JSON.stringify({ at: w.clock.now, amounts: { t2_alice: 115, t2_bob: 220 } }));
    const commit = w.kv.compareAndSet;
    w.kv.compareAndSet = async (expected, writes, deletes) => {
      const ok = await commit(expected, writes, deletes);
      if (ok && writes['wallet:t2_alice'] && writes[key]) {
        w.kv.compareAndSet = commit;
        throw new Error('Connection lost between recipients');
      }
      return ok;
    };
    expect((await w.get<ApiError>('/economy')).status).toBe('error');
    expect(JSON.parse((await w.kv.get(key))!).amounts).toEqual({ t2_bob: 220 });
    expect((await w.get<EconomyResponse>('/economy')).wallet?.balance).toBe(bob + 220);
    w.as('alice');
    expect((await w.get<EconomyResponse>('/economy')).wallet?.balance).toBe(alice + 115);
    expect(await w.kv.get(key)).toBeUndefined();
  });

  it.each(['before payment', 'after payment'])('recovers a settlement interrupted %s', async phase => {
    const run = async (inject: boolean) => {
      const w = world();
      const id = await openCafe(w);
      await w.post('/loan/take', { amount: 1000 });
      const shop = (await w.get<BusinessResponse>(`/business/${id}`)).business;
      expect((await w.post('/business/stock', { objectId: id, offerId: shop.report.approved[0].id })).status).toBe(200);
      w.clock.now += 12 * 3_600_000;
      if (inject) {
        const commit = w.kv.compareAndSet;
        w.kv.compareAndSet = async (expected, writes, deletes) => {
          if (!('eco-payout:t3_tycoon' in expected) || !writes['wallet:t2_alice']) return commit(expected, writes, deletes);
          w.kv.compareAndSet = commit;
          if (phase === 'after payment') await commit(expected, writes, deletes);
          throw new Error('interrupted');
        };
        expect((await w.get<ApiError>('/economy')).status).toBe('error');
      }
      const view = await w.get<EconomyResponse>('/economy');
      expect(await w.get<EconomyResponse>('/economy')).toEqual(view);
      expect(view.economy.places.find(p => p.objectId === id)?.firstSale?.price).toBeGreaterThan(0);
      return { wallet: view.wallet, loan: view.loan, books: view.economy.ownerNet, ranking: view.economy.ranking,
        stock: (await w.get<BusinessResponse>(`/business/${id}`)).business.stock };
    };
    expect(await run(true)).toEqual(await run(false));
  });
});

describe('locks: nothing is paid twice or lost when requests collide', () => {
  it.each(['stock', 'upgrade'])('keeps the wallet, floor and stock together when a %s save fails', async action => {
    const w = world();
    const id = await openCafe(w);
    const businessKey = 'biz:t3_tycoon:' + id;
    const keys = ['wallet:t2_alice', 'island:t3_tycoon:state', businessKey];
    const snapshot = () => Promise.all(keys.map(key => w.kv.get(key)));
    const before = await snapshot();
    const shop = (await w.get<BusinessResponse>('/business/' + id)).business;
    const body = { objectId: id, offerId: shop.report.approved[0].id };
    const cost = action === 'upgrade' ? shop.nextLevelCost : shop.stock[0].batchCost;
    expect(cost).toBeGreaterThan(0);
    const set = w.kv.set;
    const commit = w.kv.compareAndSet;
    w.kv.set = async (key, value) => {
      if (key === businessKey) throw new Error('Interrupted save');
      return set(key, value);
    };
    w.kv.compareAndSet = async (expected, writes, deletes) => {
      if (businessKey in writes) throw new Error('Interrupted save');
      return commit(expected, writes, deletes);
    };
    expect((await w.post('/business/' + action, body)).status).toBe(500);
    expect(await snapshot()).toEqual(before);
    w.kv.set = set;
    w.kv.compareAndSet = commit;
    const retry = await w.post<BusinessResponse>('/business/' + action, body);
    expect(retry.status).toBe(200);
    expect((await getOrCreateWallet(w.kv, 't2_alice')).balance).toBe(JSON.parse(before[0]!).balance - cost!);
  });

  it('runs critical sections one at a time', async () => {
    const kv = createMemoryKv();
    let inside = 0;
    let most = 0;
    await Promise.all(
      Array.from({ length: 12 }, () =>
        withLock(kv, 'x', async () => {
          inside++;
          most = Math.max(most, inside);
          await new Promise((r) => setTimeout(r, 2));
          inside--;
        })
      )
    );
    expect(most).toBe(1);
    expect(await kv.get('lock:x')).toBeUndefined();
  });

  it('twenty purchases at once spend exactly what the wallet holds, and twenty payments all arrive', async () => {
    const kv = createMemoryKv();
    const start = (await getOrCreateWallet(kv, 'u')).balance;
    const results = await Promise.all(Array.from({ length: 20 }, () => spend(kv, 'u', 400)));
    const paid = results.filter((r) => r !== null).length;
    expect(paid).toBe(Math.floor(start / 400));
    expect((await getOrCreateWallet(kv, 'u')).balance).toBe(start - paid * 400);
    await Promise.all(Array.from({ length: 20 }, () => earn(kv, 'u', 7)));
    expect((await getOrCreateWallet(kv, 'u')).balance).toBe(start - paid * 400 + 140);
  });

  it('two saves of the same revision at once: one is stored and charged, the other is told it is stale', async () => {
    const w = world();
    const init = await w.get<InitResponse>('/init');
    const body = { revision: init.island.revision, grid: init.island.grid, objects: init.island.objects };
    // Legacy open-build is off here, so an unchanged island is the simplest valid save.
    const [a, b] = await Promise.all([w.post<unknown>('/island/save', body), w.post<unknown>('/island/save', body)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });
});

describe('reporting a player-made design', () => {
  const make = async (w: ReturnType<typeof world>): Promise<string> => {
    w.as('alice');
    const r = await w.post<CreateAssetResponse>('/assets/create', { prompt: 'a tall crystal obelisk', category: 'landmark' });
    expect(r.status).toBe(200);
    await w.post('/market/list', { assetId: r.body.asset.id, price: 100 });
    return r.body.asset.id;
  };

  it('is hidden for the reporter at once, and for everyone after enough different players', async () => {
    const w = world();
    const id = await make(w);
    w.as('bob');
    expect((await w.get<MarketResponse>('/market')).listings.map((l) => l.asset.id)).toContain(id);
    const first = await w.post<ReportResponse>('/assets/report', { assetId: id, reason: 'offensive' });
    expect(first.body).toEqual({ reported: true, hiddenForAll: false });
    expect((await w.get<MarketResponse>('/market')).listings.map((l) => l.asset.id)).not.toContain(id);
    // Reporting again does not count twice.
    await w.post('/assets/report', { assetId: id, reason: 'spam' });
    w.as('carol');
    expect((await w.get<MarketResponse>('/market')).listings.map((l) => l.asset.id)).toContain(id);
    for (let i = 1; i < REPORTS_TO_HIDE; i++) {
      w.as(`r${i}`);
      const r = await w.post<ReportResponse>('/assets/report', { assetId: id, reason: 'hate' });
      expect(r.body.hiddenForAll).toBe(i + 1 >= REPORTS_TO_HIDE);
    }
    w.as('dave');
    expect((await w.get<MarketResponse>('/market')).listings.map((l) => l.asset.id)).not.toContain(id);
    // Its creator still sees it, and is not the one who may report it.
    w.as('alice');
    expect((await w.get<MarketResponse>('/market')).listings.map((l) => l.asset.id)).toContain(id);
    expect((await w.post<ApiError>('/assets/report', { assetId: id, reason: 'spam' })).status).toBe(403);
  });

  it('refuses built-in assets, unknown designs and missing reasons', async () => {
    const w = world();
    const id = await make(w);
    w.as('bob');
    expect((await w.post('/assets/report', { assetId: 'builtin:cafe', reason: 'spam' })).status).toBe(400);
    expect((await w.post('/assets/report', { assetId: id, reason: 'because' })).status).toBe(400);
    expect((await w.post('/assets/report', { assetId: id })).status).toBe(400);
  });

  it('retains both personal reports when two designs are reported at once', async () => {
    const w = world();
    await w.kv.set('gold:t2_alice', '200');
    const ids = [await make(w), await make(w)];
    w.as('bob');
    const reports = await Promise.all(ids.map(assetId => w.post('/assets/report', { assetId, reason: 'spam' })));
    expect(reports.map(r => r.status)).toEqual([200, 200]);
    expect((await w.get<MarketResponse>('/market')).listings).toEqual([]);
    for (const id of ids) expect(await w.kv.get('reports:' + id)).toBe('1');
  });

  it('a hidden design on the island is sent as a plain covered shape with no player text', async () => {
    const w = world();
    const id = await make(w);
    // Alice owns it, so it comes with her init; bob has reported it.
    w.as('bob');
    await w.post('/market/buy', { listingId: (await w.get<MarketResponse>('/market')).listings[0].id });
    const before = (await w.get<InitResponse>('/init')).assets.find((a) => a.id === id);
    expect(before?.name).not.toBe('Hidden design');
    expect(before?.prompt).toBeTruthy();
    await w.post('/assets/report', { assetId: id, reason: 'sexual' });
    const after = (await w.get<InitResponse>('/init')).assets.find((a) => a.id === id);
    expect(after).toMatchObject({ id, name: 'Hidden design', hidden: true, footprint: before?.footprint });
    expect(after?.prompt).toBeUndefined();
    expect(after?.creatorName).toBeUndefined();
    expect(after?.recipe?.parts.every((p) => p.shape === 'box')).toBe(true);
  });
});

describe('renovating and hiring', () => {
  it('a floor is paid once: the building goes up on the same land, has more room inside and serves more', async () => {
    const w = world();
    const id = await openCafe(w);
    const before = (await w.get<BusinessResponse>(`/business/${id}`)).business;
    const cafe = getBuiltinAsset('builtin:cafe');
    if (!cafe) throw new Error('no cafe');
    // A 3 x 2 cafe can carry one more storey, not two.
    expect(maxFloorsFor(cafe)).toBe(2);
    expect(before).toMatchObject({ level: 1, maxLevel: 2, staff: 0, nextLevelCost: upgradeCost(cafe, 2), staffWage: STAFF.wage, maxStaff: STAFF.max });
    const coins = (await w.get<InitResponse>('/init')).wallet?.balance ?? 0;
    const up = await w.post<BusinessResponse>('/business/upgrade', { objectId: id });
    expect(up.status).toBe(200);
    expect(up.body.wallet?.balance).toBe(coins - upgradeCost(cafe, 2));
    expect(up.body.business).toMatchObject({ level: 2, maxLevel: 2, nextLevelCost: null });
    // More floor inside, laid out by the rules: more seats, and no less of anything.
    expect(up.body.business.usableArea).toBeGreaterThan(before.usableArea * 1.6);
    expect(up.body.business.report.capacity).toBeGreaterThan(before.report.capacity);
    expect(up.body.business.report.approved.length).toBeGreaterThanOrEqual(before.report.approved.length);
    expect(up.body.business.report.attraction).toBeGreaterThanOrEqual(before.report.attraction);
    // The island carries it: the object has two floors, for everyone.
    expect(up.body.island?.objects.find((o) => o.id === id)?.floors).toBe(2);
    const init = await w.get<InitResponse>('/init');
    expect(init.island.objects.find((o) => o.id === id)?.floors).toBe(2);
    expect(init.economy.places.find((p) => p.objectId === id)).toMatchObject({ floors: 2, maxFloors: 2, nextFloorCost: null });
    // It cannot go higher, and describing the place again keeps the floor.
    expect((await w.post<ApiError>('/business/upgrade', { objectId: id })).status).toBe(400);
    const again = await w.post<BusinessResponse>('/business/validate', { objectId: id, description: 'coffee and cake' });
    expect(again.body.business.level).toBe(2);
    expect(again.body.business.usableArea).toBe(up.body.business.usableArea);
  });

  it('floors cannot be sent by a client: a save keeps what was paid for and invents none', async () => {
    const w = world();
    const id = await openCafe(w);
    await w.post('/business/upgrade', { objectId: id });
    const init = await w.get<InitResponse>('/init');
    const forged = init.island.objects.map((o) => (o.id === id ? { ...o, floors: 1 } : { ...o, floors: 9 }));
    const saved = await w.post<{ island: InitResponse['island'] }>('/island/save', { revision: init.island.revision, grid: init.island.grid, objects: forged });
    expect(saved.status).toBe(200);
    expect(saved.body.island.objects.find((o) => o.id === id)?.floors).toBe(2);
    expect(saved.body.island.objects.filter((o) => o.id !== id).every((o) => o.floors === undefined)).toBe(true);
  });

  it('how high a building may go follows the ground it stands on; a taller blueprint has more floor and the same footprint', () => {
    const area = (w: number, d: number): number => maxFloorsFor({ ...(getBuiltinAsset('builtin:cafe') as NonNullable<ReturnType<typeof getBuiltinAsset>>), footprint: [w, d] });
    expect([area(1, 1), area(2, 1), area(2, 2), area(3, 2), area(3, 3), area(4, 3), area(5, 5)]).toEqual([1, 1, 2, 2, 2, 3, 3]);
    expect(maxFloorsFor(getBuiltinAsset('builtin:lighthouse') as NonNullable<ReturnType<typeof getBuiltinAsset>>)).toBe(1);
    const bp = getBuiltinAsset('builtin:cafe')?.blueprint;
    if (!bp) throw new Error('no blueprint');
    const two = raiseBlueprint(bp, 2);
    expect(raiseBlueprint(bp, 1)).toBe(bp);
    expect(two.footprint).toEqual(bp.footprint);
    expect(measureBlueprint(two).floorArea).toBeGreaterThan(measureBlueprint(bp).floorArea * 1.6);
    expect(measureBlueprint(two).maxHeight).toBeCloseTo(measureBlueprint(bp).maxHeight + STOREY_HEIGHT, 1);
    const ground = (b: typeof bp) => b.volumes.filter((v) => (v.elevation ?? 0) < 0.05);
    expect(ground(two).every((v, i) => (v.windows?.rows ?? 0) === (ground(bp)[i].windows ? (ground(bp)[i].windows?.rows ?? 0) + 1 : 0))).toBe(true);
  });

  it('staff cost wages every day and let the place serve more', async () => {
    const w = world();
    const id = await openCafe(w);
    const before = (await w.get<BusinessResponse>(`/business/${id}`)).business.report;
    const hired = (await w.post<BusinessResponse>('/business/staff', { objectId: id, delta: 1 })).body.business;
    expect(hired.staff).toBe(1);
    expect(hired.report.dailyUpkeep).toBe(before.dailyUpkeep + STAFF.wage);
    expect(hired.report.approved[0].dailyLimit).toBe(Math.floor(before.approved[0].dailyLimit * (1 + STAFF.capacity)));
    expect(hired.report.quality).toBeCloseTo(before.quality + STAFF.quality, 2);
    for (let i = 1; i < STAFF.max; i++) await w.post('/business/staff', { objectId: id, delta: 1 });
    expect((await w.post('/business/staff', { objectId: id, delta: 1 })).status).toBe(400);
    for (let i = 0; i < STAFF.max; i++) await w.post('/business/staff', { objectId: id, delta: -1 });
    expect((await w.post('/business/staff', { objectId: id, delta: -1 })).status).toBe(400);
    expect((await w.get<BusinessResponse>(`/business/${id}`)).business.report.dailyUpkeep).toBe(before.dailyUpkeep);
  });

  it('only the operator may renovate or hire, and only once the place is open', async () => {
    const w = world();
    const init = await w.get<InitResponse>('/init');
    // A catalog shop opens by itself as soon as it is somebody's, so the place that is not open is a home.
    const home = init.island.objects.find((o) => o.assetId === 'builtin:cottage');
    if (!home) throw new Error('no cottage');
    await setFixtureBuildingOwner(w.kv, init.island.id, home.id, 't2_alice');
    expect((await w.post('/business/upgrade', { objectId: home.id })).status).toBe(403);
    const id = await openCafe(w);
    w.as('mallory');
    expect((await w.post('/business/upgrade', { objectId: id })).status).toBe(403);
    expect((await w.post('/business/staff', { objectId: id, delta: 1 })).status).toBe(403);
  });
});

describe('island days', () => {
  it('every island has its own fixed calendar, with ordinary days and special ones', () => {
    const seen = new Set<string>();
    let calm = 0;
    for (let day = 0; day < 400; day++) {
      const e = eventFor(1234, day);
      expect(e).toBe(eventFor(1234, day));
      expect(ISLAND_EVENTS[e.id]).toBe(e);
      seen.add(e.id);
      if (e.id === 'calm') calm++;
    }
    expect(seen.size).toBe(Object.keys(ISLAND_EVENTS).length);
    expect(calm).toBeGreaterThan(120);
    expect(calm).toBeLessThan(200);
    expect(Array.from({ length: 30 }, (_, d) => eventFor(1, d).id)).not.toEqual(Array.from({ length: 30 }, (_, d) => eventFor(2, d).id));
  });

  it('the economy says what today is and what tomorrow will be', async () => {
    const w = world();
    const init = await w.get<InitResponse>('/init');
    const day = init.economy.day;
    expect(init.economy.event).toBe(eventFor(init.island.seed, day).id);
    expect(init.economy.tomorrow).toBe(eventFor(init.island.seed, day + 1).id);
  });
});

describe('ranking', () => {
  it('lists owners by what their places cleared today and keeps a running total', async () => {
    const w = world();
    const id = await openCafe(w);
    w.as('bob');
    const init = await w.get<InitResponse>('/init');
    const bakery = init.island.objects.find((o) => o.assetId === 'builtin:bakery');
    if (!bakery) throw new Error('no bakery');
    await setFixtureBuildingOwner(w.kv, init.island.id, bakery.id, 't2_bob');
    await w.post('/business/validate', { objectId: bakery?.id, description: 'a bakery selling bread' });
    w.clock.now += 600 * SLICE_MS;
    const eco = (await w.get<EconomyResponse>('/economy')).economy;
    expect(eco.ranking.map((r) => r.name).sort()).toEqual(['alice', 'bob']);
    expect(eco.ranking[0].today).toBeGreaterThanOrEqual(eco.ranking[1].today);
    const alice = eco.ranking.find((r) => r.name === 'alice');
    const cafe = eco.places.find((p) => p.objectId === id);
    expect(alice).toMatchObject({ places: 1, today: cafe?.netToday, total: cafe?.netToday });
    expect(alice?.total).toBeGreaterThan(0);
  });
});

describe('the island bank', () => {
  it('lends up to its limit, charges interest by the day, and is paid back', async () => {
    const w = world();
    const start = (await w.get<InitResponse>('/init')).wallet?.balance ?? 0;
    expect((await w.get<InitResponse>('/init')).loan).toMatchObject({ owed: 0, limit: LOAN.limit });
    expect((await w.post('/loan/take', { amount: 123 })).status).toBe(400);
    expect((await w.post('/loan/take', { amount: LOAN.limit + LOAN.step })).status).toBe(403);
    const taken = await w.post<LoanResponse>('/loan/take', { amount: 2000 });
    expect(taken.body).toMatchObject({ wallet: { balance: start + 2000 }, loan: { owed: 2000 } });
    expect((await w.post('/loan/take', { amount: LOAN.limit - 1500 })).status).toBe(403);
    // Two days later it has grown by simple interest.
    w.clock.now += 2 * 86_400_000;
    const owed = Math.ceil(2000 * (1 + (LOAN.interestPercentPerDay / 100) * 2));
    expect((await w.get<InitResponse>('/init')).loan?.owed).toBe(owed);
    const part = await w.post<LoanResponse>('/loan/repay', { amount: 500 });
    expect(part.body.loan.owed).toBe(owed - 500);
    const rest = await w.post<LoanResponse>('/loan/repay', {});
    expect(rest.body.loan.owed).toBe(0);
    expect((await w.post('/loan/repay', {})).status).toBe(400);
    // The whole episode cost exactly the interest (the daily gift aside).
    const gift = (await w.get<InitResponse>('/init')).wallet?.balance ?? 0;
    expect(rest.body.wallet.balance).toBe(gift);
    expect(start + 2000 - owed).toBeLessThanOrEqual(rest.body.wallet.balance);
  });

  it('while a loan is open the bank takes its share of what the shops earn', async () => {
    const w = world();
    const id = await openCafe(w);
    await w.post('/loan/take', { amount: 1000 });
    const before = (await w.get<EconomyResponse>('/economy')).wallet?.balance ?? 0;
    w.clock.now += 240 * SLICE_MS;
    const eco = await w.get<EconomyResponse>('/economy');
    const net = eco.economy.places.find((p) => p.objectId === id)?.netToday ?? 0;
    expect(net).toBeGreaterThan(0);
    const withheld = 1000 - (eco.loan?.owed ?? 0);
    expect(withheld).toBeGreaterThan(0);
    expect(withheld).toBeLessThanOrEqual(Math.ceil((net * LOAN.withheldPercent) / 100));
    expect((eco.wallet?.balance ?? 0) - before).toBe(net - withheld);
  });
});

describe('stock bought ahead', () => {
  it('a batch is paid once at a discount; sales come out of it and cost nothing more; an empty shelf never closes the shop', async () => {
    const w = world();
    const id = await openCafe(w);
    const biz = (await w.get<BusinessResponse>(`/business/${id}`)).business;
    const coffee = biz.report.approved[0];
    const units = batchUnits(coffee.scale ?? 1);
    const price = batchCost(coffee.unitCost, coffee.scale ?? 1);
    expect(biz.stock.find((x) => x.offerId === coffee.id)).toEqual({ offerId: coffee.id, left: 0, batchUnits: units, batchCost: price });
    expect(price).toBeLessThan(units * coffee.unitCost);
    const coins = (await w.get<InitResponse>('/init')).wallet?.balance ?? 0;
    const bought = await w.post<BusinessResponse>('/business/stock', { objectId: id, offerId: coffee.id });
    expect(bought.body.wallet?.balance).toBe(coins - price);
    expect(bought.body.business.stock.find((x) => x.offerId === coffee.id)?.left).toBe(units);

    // Some hours of trade: every coffee sold came out of the stock, so only the cake's cost is in the books.
    w.clock.now += 200 * SLICE_MS;
    const eco = await w.get<EconomyResponse>('/economy');
    const place = eco.economy.places.find((p) => p.objectId === id);
    const soldCoffee = place?.offers.find((o) => o.id === coffee.id)?.soldToday ?? 0;
    expect(soldCoffee).toBeGreaterThan(0);
    expect(soldCoffee).toBeLessThan(units);
    const others = biz.report.approved.filter((o) => o.id !== coffee.id).reduce((sum, o) => sum + (place?.offers.find((x) => x.id === o.id)?.soldToday ?? 0) * o.unitCost, 0);
    expect((place?.revenueToday ?? 0) - (place?.netToday ?? 0)).toBe(others);
    expect(eco.wallet?.balance).toBe(coins - price + (place?.netToday ?? 0));
    expect((await w.get<BusinessResponse>(`/business/${id}`)).business.stock.find((x) => x.offerId === coffee.id)?.left).toBe(units - soldCoffee);

    // Run it dry: the shop keeps selling, at the normal cost per sale again.
    for (let i = 0; i < 6; i++) {
      w.clock.now += 400 * SLICE_MS;
      await w.get<EconomyResponse>('/economy');
    }
    const later = (await w.get<BusinessResponse>(`/business/${id}`)).business;
    expect(later.stock.find((x) => x.offerId === coffee.id)?.left).toBe(0);
    const day = (await w.get<EconomyResponse>('/economy')).economy.places.find((p) => p.objectId === id);
    expect(day?.salesToday ?? 0).toBeGreaterThan(0);
  });

  it('the stockroom has a limit, and only the operator may fill it', async () => {
    const w = world();
    const id = await openCafe(w);
    const coffee = (await w.get<BusinessResponse>(`/business/${id}`)).business.report.approved[0];
    await w.post('/loan/take', { amount: 5000 });
    for (let i = 0; i < STOCK.maxBatches; i++) expect((await w.post('/business/stock', { objectId: id, offerId: coffee.id })).status).toBe(200);
    expect((await w.post('/business/stock', { objectId: id, offerId: coffee.id })).status).toBe(403);
    expect((await w.get<BusinessResponse>(`/business/${id}`)).business.stock.find((x) => x.offerId === coffee.id)?.batchCost).toBeNull();
    expect((await w.post('/business/stock', { objectId: id, offerId: 'nope' })).status).toBe(404);
    w.as('mallory');
    expect((await w.post('/business/stock', { objectId: id, offerId: coffee.id })).status).toBe(403);
  });
});
