import { describe, expect, it } from 'vitest';
import type { BuildingTradeResponse, BusinessResponse, EconomyResponse, InitResponse, TipsCollectResponse } from '../shared/api/contracts';
import { TIPS, tipsOn } from '../shared/economy/progress';
import { SLICE_MS, SLICES_PER_DAY } from '../shared/economy/sim';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';
import type { RequestContext } from './ports/kv';
import { setFixtureBuildingOwner } from './testing/buildings';

/**
 * A shop that changes hands in the middle of a day. Everything "mine" about it (the shop window, the ledger rows,
 * the owner's books, the tip jar) counts only what its operator earned since taking it over.
 */
const world = () => {
  const kv = createMemoryKv();
  const clock = { now: 7000 * SLICES_PER_DAY * SLICE_MS + 60 * SLICE_MS };
  let who = 'seller';
  const api = createApi({ kv, now: () => clock.now, getContext: (): RequestContext => ({ postId: 't3_handover', userId: `t2_${who}`, username: who, subredditName: 's' }) });
  const get = async <T>(path: string): Promise<T> => (await (await api.request(path)).json()) as T;
  const post = async <T>(path: string, body: unknown): Promise<{ status: number; body: T }> => {
    const res = await api.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as T };
  };
  const as = (name: string) => { who = name; };
  const hours = (h: number) => { clock.now += Math.round((h * 3600_000) / SLICE_MS) * SLICE_MS; };
  return { kv, clock, get, post, as, hours };
};

describe('a shop that changes hands', () => {
  it('shows its buyer only what they earned there, leaves the seller’s tips with the seller, and ranks only operators', async () => {
    const w = world();
    const init = await w.get<InitResponse>('/init');
    const cafe = init.island.objects.find(o => o.assetId === 'builtin:cafe')!;
    await setFixtureBuildingOwner(w.kv, init.island.id, cafe.id, 't2_seller');
    expect((await w.post<BusinessResponse>('/business/validate', { objectId: cafe.id, description: 'coffee and cake' })).status).toBe(200);
    expect((await w.post('/business/staff', { objectId: cafe.id, delta: 1 })).status).toBe(200);

    // The seller's morning.
    w.hours(3);
    const morning = await w.get<EconomyResponse>('/economy');
    const sellerRow = morning.economy.places.find(p => p.objectId === cafe.id)!;
    const sellerBooks = morning.economy.ownerNet.t2_seller;
    expect(sellerRow.revenueToday).toBeGreaterThan(0);
    expect(sellerRow.revenueToday).toBe(sellerBooks.revenue);
    expect(sellerRow.netToday).toBe(sellerBooks.today);
    // The roof tag names the shop, not the kind of place the keyword rules took it for.
    expect(sellerRow.label).toBe('Seaside Cafe');
    expect(sellerRow.visitorsToday).toBe(sellerBooks.visitorsToday);
    expect(sellerRow.salesToday).toBe(sellerBooks.salesToday);
    expect(sellerRow.recentSales.length).toBeGreaterThan(0);
    const sellerTips = morning.tips![cafe.id];
    expect(sellerTips).toBe(Math.min(TIPS.jar, tipsOn(sellerRow.revenueToday)));
    expect(sellerTips).toBeGreaterThan(0);

    // Sold at noon without emptying the jar.
    const listed = await w.post<BuildingTradeResponse>('/building/list', { objectId: cafe.id, price: 1500 });
    expect(listed.status).toBe(200);
    const sale = listed.body.island.objects.find(o => o.id === cafe.id)!.sale!;
    w.as('buyer');
    expect((await w.post('/building/purchase', { objectId: cafe.id, price: sale.price, listedRevision: sale.listedRevision })).status).toBe(200);
    const handed = await w.get<EconomyResponse>('/economy');
    const fresh = handed.economy.places.find(p => p.objectId === cafe.id)!;
    expect(fresh.operatorId).toBe('t2_buyer');
    // Nothing earned yet: the morning stays the seller's, and so do the tips left in it, its guests, sales and receipts.
    expect(fresh).toMatchObject({ revenueToday: 0, netToday: 0, netYesterday: null, visitorsToday: 0, salesToday: 0, recentSales: [] });
    expect(fresh.firstSale).toBeUndefined();
    // The place's whole day is still there for its grade gauge and the island's totals.
    expect(fresh.placeVisitorsToday).toBe(sellerRow.placeVisitorsToday);
    expect(fresh.placeSalesToday).toBe(sellerRow.placeSalesToday);
    expect(fresh.gradeProgress).toBe(sellerRow.gradeProgress);
    const handedAt = w.clock.now;
    expect(handed.tips).toEqual({});
    // The seller runs nothing here now: no place on the podium (the island's only shop gets the first medal).
    expect(handed.economy.ranking.map(r => r.userId)).not.toContain('t2_seller');
    expect(handed.economy.ownerNet.t2_seller.today).toBe(sellerBooks.today);

    // The buyer's afternoon: every number of the place is the buyer's own books.
    w.hours(2);
    const afternoon = await w.get<EconomyResponse>('/economy');
    const buyerRow = afternoon.economy.places.find(p => p.objectId === cafe.id)!;
    const buyerBooks = afternoon.economy.ownerNet.t2_buyer;
    expect(buyerBooks.revenue).toBeGreaterThan(0);
    expect(buyerRow.revenueToday).toBe(buyerBooks.revenue);
    expect(buyerRow.netToday).toBe(buyerBooks.today);
    expect(buyerRow.revenueToday - buyerRow.netToday).toBe(buyerBooks.costs);
    // Guests and sales next to that money are the buyer's too; the building's day only fills the gauge.
    expect(buyerRow.visitorsToday).toBe(buyerBooks.visitorsToday);
    expect(buyerRow.salesToday).toBe(buyerBooks.salesToday);
    expect(buyerRow.salesToday).toBeGreaterThan(0);
    expect(buyerRow.placeSalesToday).toBe(sellerRow.placeSalesToday + buyerRow.salesToday);
    expect(buyerRow.placeVisitorsToday).toBe(sellerRow.placeVisitorsToday + buyerRow.visitorsToday);
    // Its receipts start at the handover.
    expect(buyerRow.recentSales.length).toBe(Math.min(6, buyerRow.salesToday));
    expect(buyerRow.recentSales.every(sale => sale.at >= handedAt)).toBe(true);
    expect(afternoon.economy.ranking.map(r => r.userId)).toEqual(['t2_buyer']);
    // The jar holds the buyer's tips only.
    const buyerTips = afternoon.tips![cafe.id];
    expect(buyerTips).toBe(Math.min(TIPS.jar, tipsOn(buyerBooks.revenue)));
    const before = afternoon.wallet!.balance;
    const collected = await w.post<TipsCollectResponse>('/tips/collect', { objectId: cafe.id });
    expect(collected.body.paid).toBe(buyerTips);
    expect(collected.body.wallet.balance).toBe(before + buyerTips);

    // The next morning the buyer's yesterday is the afternoon, not the whole day.
    w.hours(24 - 5 + 1);
    const next = await w.get<EconomyResponse>('/economy');
    const row = next.economy.places.find(p => p.objectId === cafe.id)!;
    expect(row.netYesterday).toBe(next.economy.ownerNet.t2_buyer.yesterday);
  });

  it('a shop bought back the same day does not pay its earlier tips a second time', async () => {
    const w = world();
    const init = await w.get<InitResponse>('/init');
    const cafe = init.island.objects.find(o => o.assetId === 'builtin:cafe')!;
    await setFixtureBuildingOwner(w.kv, init.island.id, cafe.id, 't2_seller');
    await w.post('/business/validate', { objectId: cafe.id, description: 'coffee and cake' });
    w.hours(3);
    const first = await w.post<TipsCollectResponse>('/tips/collect', { objectId: cafe.id });
    expect(first.body.paid).toBeGreaterThan(0);
    const trade = async (from: string, to: string) => {
      w.as(from);
      const listed = await w.post<BuildingTradeResponse>('/building/list', { objectId: cafe.id, price: 1 });
      const sale = listed.body.island.objects.find(o => o.id === cafe.id)!.sale!;
      w.as(to);
      expect((await w.post('/building/purchase', { objectId: cafe.id, price: 1, listedRevision: sale.listedRevision })).status).toBe(200);
    };
    await trade('seller', 'buyer');
    // The buyer runs it for an hour and empties the jar of that hour's tips.
    w.hours(1);
    const buyers = await w.post<TipsCollectResponse>('/tips/collect', { objectId: cafe.id });
    expect(buyers.body.paid).toBeGreaterThan(0);
    await trade('buyer', 'seller');
    w.hours(1);
    const back = await w.get<EconomyResponse>('/economy');
    const place = back.economy.places.find(p => p.objectId === cafe.id)!;
    // The seller's books for the place hold the morning and the last hour; the morning's tips were already taken.
    expect(place.revenueToday).toBe(back.economy.ownerNet.t2_seller.revenue);
    expect(back.tips?.[cafe.id] ?? 0).toBe(Math.min(TIPS.jar, Math.max(0, tipsOn(place.revenueToday) - first.body.paid)));
    expect(back.tips?.[cafe.id] ?? 0).toBeLessThan(first.body.paid);
  });
});
