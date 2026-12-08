import { describe, expect, it } from 'vitest';
import type { ApiError, BuildingTradeResponse, BusinessResponse, BuyLandResponse, CreateAssetResponse, EconomyResponse, LandValueMap, LandMarketResponse, LandQuoteResponse, SaveIslandResponse } from '../shared/api/contracts';
import { getBuiltinAsset } from '../shared/assets/catalog';
import { SLICE_MS } from '../shared/economy/sim';
import { freeTilesLeft } from '../shared/world/land';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';
import { businessRecordKey } from './services/businessService';
import { createIsland, islandKey, storeIsland } from './services/islandService';
import { ownedAssetIds } from './services/marketService';
import { getOrCreateWallet } from './services/walletService';

const fixture = async () => {
  const kv = createMemoryKv();
  const clock = { now: 4_000 * SLICE_MS };
  const islands = createIsland('market', clock.now);
  const cafe = { ...islands.objects.find(o => o.assetId === 'builtin:cafe')!, x: 15.5, z: 15, rot: 0, owner: 'seller' };
  const claim = { id: 'plot', owner: 'seller', ownerName: 'seller', x0: 13, y0: 13, w: 5, d: 5 };
  const island = { ...islands, objects: [cafe], claims: [claim] };
  await storeIsland(kv, island);
  const api = createApi({ kv, now: () => clock.now, getContext: req => {
    const user = req.headers.get('user');
    return { postId: island.id, username: user, userId: user, subredditName: 's' };
  } });
  const call = async <T>(user: string, path: string, input?: unknown) => {
    const r = await api.request(path, { method: input === undefined ? 'GET' : 'POST',
      headers: { user, 'content-type': 'application/json' }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
    return { code: r.status, data: await r.json() as T };
  };
  return { kv, cafe, claim, island, clock, call };
};

describe('parcel exchange', () => {
  it('moves the deed, staffed business and payments to exactly one buyer while preserving the original grant', async () => {
    const { kv, cafe, claim, clock, call } = await fixture();
    const opened = await call<BusinessResponse>('seller', '/business/validate', { objectId: cafe.id, description: 'coffee and cake' });
    expect(opened.code).toBe(200);
    await call('seller', '/business/staff', { objectId: cafe.id, delta: 1 });
    const directory = (await call<LandMarketResponse>('bob', '/land/market')).data;
    expect(directory.parcels[0].claim.id).toBe(claim.id);
    expect(directory.parcels[0].claim.askingPrice).toBeUndefined();
    const listed = await call<BuyLandResponse>('seller', '/land/list', { claimId: claim.id, revision: 1, price: 700 });
    expect(listed.code).toBe(200);
    const market = (await call<LandMarketResponse>('bob', '/land/market')).data;
    expect(market.parcels[0]).toMatchObject({ includedObjects: 1, canList: false, claim: { askingPrice: 700 } });
    expect(market.parcels[0].appraisal).toBeGreaterThan(25 * 200);
    const offer = { revision: market.revision, claimId: claim.id, price: 700 };
    expect((await call('bob', '/land/purchase', { ...offer, price: 699 })).code).toBe(409);
    expect((await call('seller', '/land/purchase', offer)).code).toBe(403);
    clock.now += 70 * SLICE_MS;
    const sellerBefore = (await call<EconomyResponse>('seller', '/economy')).data.wallet!.balance;
    const results = await Promise.all(['bob', 'carol'].map(u => call<BuyLandResponse>(u, '/land/purchase', offer)));
    expect(results.map(r => r.code).sort()).toEqual([200, 409]);
    const sold = results.find(r => r.code === 200)!.data;
    const buyer = sold.island.claims![0].owner;
    expect(sold.island.claims![0].askingPrice).toBeUndefined();
    expect(sold.island.objects[0].owner).toBe(buyer);
    expect(sold.wallet.balance).toBe(4300);
    expect((await getOrCreateWallet(kv, 'seller')).balance).toBe(sellerBefore + 700);
    expect(freeTilesLeft(sold.island.claims!, 'seller')).toBe(0);
    expect(freeTilesLeft(sold.island.claims!, buyer)).toBe(25);
    expect((await call<BusinessResponse>(buyer, '/business/' + cafe.id)).data.business).toMatchObject({ operatorId: buyer, operatorName: buyer, staff: 1, canOperate: true });
    expect((await call('seller', '/business/staff', { objectId: cafe.id, delta: -1 })).code).toBe(403);
    clock.now += 180 * SLICE_MS;
    expect((await call<EconomyResponse>(buyer, '/economy')).data.wallet!.balance).toBeGreaterThan(4300);
    expect((await getOrCreateWallet(kv, 'seller')).balance).toBe(sellerBefore + 700);
  });

  it('retains the deed and both balances after insufficient funds, canceled listings and failed commits', async () => {
    const { kv, island, claim, call } = await fixture();
    const params = { claimId: claim.id, revision: 1, price: 5001 };
    expect((await call('bob', '/land/list', params)).code).toBe(403);
    expect((await call('seller', '/land/list', { ...params, price: -1 })).code).toBe(400);
    expect((await call('seller', '/land/list', params)).code).toBe(200);
    expect((await call('bob', '/land/purchase', { ...params, revision: 2 })).code).toBe(402);
    expect((await call('seller', '/land/list', { ...params, revision: 2, price: 250 })).code).toBe(200);
    expect((await call('seller', '/land/unlist', { ...params, revision: 3 })).code).toBe(200);
    expect((await call('bob', '/land/purchase', { ...params, revision: 4, price: 250 })).code).toBe(409);
    expect((await call('seller', '/land/list', { ...params, revision: 4, price: 250 })).code).toBe(200);
    const atomic = kv.compareAndSet;
    kv.compareAndSet = (read, writes, deletes) => islandKey(island.id) in writes ? Promise.resolve(false) : atomic(read, writes, deletes);
    expect((await call('bob', '/land/purchase', { ...params, revision: 5, price: 250 })).code).toBe(409);
    expect((await getOrCreateWallet(kv, 'seller')).balance).toBe(5000);
    expect((await getOrCreateWallet(kv, 'bob')).balance).toBe(5000);
    const market = (await call<LandMarketResponse>('bob', '/land/market')).data;
    expect(market.parcels[0].claim).toMatchObject({ owner: 'seller', askingPrice: 250 });
  });

  it('blocks split buildings and values adjacent plots above equal plots outside the catchment', async () => {
    const { kv, island, claim, cafe, call } = await fixture();
    await storeIsland(kv, { ...island, objects: [{ ...cafe, x: claim.x0 }] });
    expect((await call('seller', '/land/list', { claimId: claim.id, revision: 1, price: 300 })).code).toBe(403);
    expect((await call<LandMarketResponse>('seller', '/land/market')).data.parcels[0].restriction).toMatch(/boundary/);
    // A catalog cafe opens as soon as it stands on someone's land, so the undeveloped price is read without it.
    await storeIsland(kv, { ...island, objects: [] });
    const near = await call<LandQuoteResponse>('seller', '/land/quote', { revision: 1, x0: 12, y0: 17, w: 1, d: 1 });
    const far = await call<LandQuoteResponse>('seller', '/land/quote', { revision: 1, x0: 32, y0: 32, w: 1, d: 1 });
    expect(far.data.price).toBe(200);
    await storeIsland(kv, { ...island, objects: [{ ...cafe, x: claim.x0 }] });
    await call('seller', '/business/validate', { objectId: cafe.id, description: 'coffee' });
    const developed = await call<LandQuoteResponse>('seller', '/land/quote', { revision: 1, x0: 12, y0: 17, w: 1, d: 1 });
    expect(developed.data.price).toBeGreaterThan(far.data.price);
    expect(developed.data.price).toBeGreaterThan(near.data.price);
  });

  it('colors available land with the same pre-grant per-tile prices as single-tile quotes', async () => {
    const { call, cafe } = await fixture();
    await call('seller', '/business/validate', { objectId: cafe.id, description: 'coffee' });
    const { data: map } = await call<LandValueMap>('visitor', '/land/values', {});
    const at = (x: number, y: number) => map.values[y * map.width + x];
    expect(at(0, 10)).toBe(0);
    expect(at(15, 15)).toBe(0);
    for (const x of [12, 32]) {
      const { data: quote } = await call<LandQuoteResponse>('visitor', '/land/quote', { x0: x, y0: 15, w: 1, d: 1 });
      expect(quote.price).toBe(0);
      expect(at(x, 15)).toBe(quote.appraisal);
    }
    expect(at(12, 15)).toBeGreaterThan(at(32, 15));
  });

  it('applies the founding allowance to the most valuable new tiles', async () => {
    const { call, cafe } = await fixture();
    await call('seller', '/business/validate', { objectId: cafe.id, description: 'coffee' });
    const rect = { x0: 7, y0: 13, w: 6, d: 5 };
    const { data: quote } = await call<LandQuoteResponse>('buyer', '/land/quote', rect);
    const ordered = quote.tiles.map(tile => tile.value).sort((a, b) => a - b);
    expect(ordered[29]).toBeGreaterThan(ordered[0]);
    expect(quote.tiles.filter(tile => tile.status === 'free')).toHaveLength(25);
    expect(quote.price).toBe(ordered.slice(0, 5).reduce((sum, value) => sum + value, 0));
    const bought = await call<BuyLandResponse>('buyer', '/land/buy', { ...rect, expectedPrice: quote.price });
    expect(bought.data.paid).toBe(quote.price);
  });

  it('charges the individual quotes for new tiles when the selection overlaps owned valuable land', async () => {
    const { call, cafe } = await fixture();
    await call('seller', '/business/validate', { objectId: cafe.id, description: 'coffee' });
    const selection = { x0: 9, y0: 15, w: 6, d: 1 };
    const { data: quote } = await call<LandQuoteResponse>('seller', '/land/quote', selection);
    expect(quote.tiles.map(tile => tile.status)).toEqual(['paid', 'paid', 'paid', 'paid', 'owned', 'owned']);
    const paid: number[] = [];
    for (let x = 9; x <= 12; x++) {
      const single = await call<LandQuoteResponse>('seller', '/land/quote', { x0: x, y0: 15, w: 1, d: 1 });
      paid.push(single.data.price);
    }
    expect(new Set(paid).size).toBeGreaterThan(1);
    expect(quote.tiles.slice(0, 4).map(tile => tile.value)).toEqual(paid);
    expect(quote.price).toBe(paid.reduce((sum, value) => sum + value, 0));
    const bought = await call<BuyLandResponse>('seller', '/land/buy', { ...selection, expectedPrice: quote.price });
    expect(bought.code).toBe(200);
    expect(bought.data.paid).toBe(quote.price);
  });

  it('includes trade since the last visit in the quote and requires confirmation of the new price', async () => {
    const { kv, cafe, clock, call } = await fixture();
    await call('seller', '/business/validate', { objectId: cafe.id, description: 'coffee and cake' });
    const plot = { revision: 1, x0: 12, y0: 15, w: 1, d: 1 };
    const original = await call<LandQuoteResponse>('seller', '/land/quote', plot);
    expect(original.code).toBe(200);

    clock.now += 600 * SLICE_MS;
    const live = await call<LandQuoteResponse>('seller', '/land/quote', plot);
    expect(live.code).toBe(200);
    expect(live.data.price).toBeGreaterThan(original.data.price);
    expect(JSON.parse((await kv.get('eco:market'))!).lastSlice).toBe(clock.now / SLICE_MS);
    const wallet = await getOrCreateWallet(kv, 'seller');
    expect((await call('seller', '/land/buy', { ...plot, expectedPrice: original.data.price })).code).toBe(409);
    expect(await getOrCreateWallet(kv, 'seller')).toEqual(wallet);
    const bought = await call<BuyLandResponse>('seller', '/land/buy', { ...plot, expectedPrice: live.data.price });
    expect(bought.code).toBe(200);
    expect(bought.data.island.claims).toHaveLength(2);
    expect(bought.data.wallet.balance).toBe(wallet.balance - live.data.price);
  });
});

describe('placed building exchange', () => {
  it('sells a running cafe exactly once, pays the owner, and leaves the land behind', async () => {
    const { kv, cafe, claim, clock, call } = await fixture();
    const property = { objectId: cafe.id };
    await call('seller', '/business/validate', { ...property, description: 'coffee and cake' });
    await call('seller', '/business/staff', { ...property, delta: 1 });
    await call('seller', '/land/list', { claimId: claim.id, revision: 1, price: 3000 });
    const listed = await call<BuildingTradeResponse>('seller', '/building/list', { ...property, price: 700 });
    expect(listed.code).toBe(200);
    const sale = listed.data.island.objects[0].sale!;
    expect(sale).toMatchObject({ price: 700, sellerId: 'seller' });
    const buy = { ...property, price: sale.price, listedRevision: sale.listedRevision };
    expect((await call('seller', '/building/purchase', buy)).code).toBe(403);
    clock.now += 50 * SLICE_MS;
    const sellerWallet = (await call<EconomyResponse>('seller', '/economy')).data.wallet!;
    const bought = await Promise.all(['bob', 'carol'].map(u => call<BuildingTradeResponse>(u, '/building/purchase', buy)));
    expect(bought.map(r => r.code).sort()).toEqual([200, 409]);
    const result = bought.find(r => r.code === 200)!.data;
    const buyer = result.island.objects[0].owner!;
    expect(result.island.objects[0]).toMatchObject({ ownerName: buyer });
    expect(result.island.objects[0].sale).toBeUndefined();
    expect(result.island.claims![0]).toEqual(claim);
    expect(result.wallet.balance).toBe(4300);
    expect((await getOrCreateWallet(kv, 'seller')).balance).toBe(sellerWallet.balance + 700);
    expect((await call<BusinessResponse>(buyer, '/business/' + cafe.id)).data.business).toMatchObject({ operatorId: buyer, operatorName: buyer, staff: 1, canOperate: true });
    expect((await call('seller', '/business/price', { ...property, offerId: 'drink', price: 20 })).code).toBe(403);
    expect((await call('seller', '/building/list', { ...property, price: 800 })).code).toBe(403);
    expect((await call('seller', '/island/save', { revision: result.island.revision, grid: result.island.grid, objects: [] })).code).toBe(403);
    expect((await call('seller', '/land/list', { claimId: claim.id, revision: result.island.revision, price: 3000 })).code).toBe(403);
    expect((await call('someone', '/land/purchase', { claimId: claim.id, revision: result.island.revision, price: 3000 })).code).toBe(403);
    clock.now += 180 * SLICE_MS;
    expect((await call<EconomyResponse>(buyer, '/economy')).data.wallet!.balance).toBeGreaterThan(4300);
    expect((await getOrCreateWallet(kv, 'seller')).balance).toBe(sellerWallet.balance + 700);
    expect((await call(buyer, '/building/list', { ...property, price: 710 })).code).toBe(200);
  });

  it('checks the live, owner-authored offer including after cancellation and relisting at the same price', async () => {
    const { kv, cafe, island, call } = await fixture();
    const property = { objectId: cafe.id };
    const list = (price: number) => call<BuildingTradeResponse>('seller', '/building/list', { ...property, price });
    const buy = (price: number, listedRevision: number) => call<BuildingTradeResponse>('bob', '/building/purchase', { ...property, price, listedRevision });
    expect((await buy(50, 1)).code).toBe(409);
    expect((await call('bob', '/building/list', { ...property, price: 1 })).code).toBe(403);
    expect((await list(0)).code).toBe(400);
    const expensive = (await list(6000)).data.island.objects[0].sale!;
    expect((await buy(6000, expensive.listedRevision)).code).toBe(402);
    const offer = (await list(80)).data.island.objects[0].sale!;
    expect((await buy(offer.price + 1, offer.listedRevision)).code).toBe(409);
    expect((await call('bob', '/building/unlist', property)).code).toBe(403);
    expect((await call('seller', '/building/unlist', property)).code).toBe(200);
    expect((await buy(offer.price, offer.listedRevision)).code).toBe(409);
    const relisted = (await list(offer.price)).data.island.objects[0].sale!;
    expect((await buy(offer.price, offer.listedRevision)).code).toBe(409);
    const atomic = kv.compareAndSet;
    kv.compareAndSet = (expected, writes, deletes) => islandKey(island.id) in writes ? Promise.resolve(false) : atomic(expected, writes, deletes);
    expect((await buy(relisted.price, relisted.listedRevision)).code).toBe(409);
    expect((await getOrCreateWallet(kv, 'seller')).balance).toBe(5000);
    expect((await getOrCreateWallet(kv, 'bob')).balance).toBe(5000);
    expect(JSON.parse((await kv.get(islandKey(island.id)))!).objects[0]).toMatchObject({ owner: 'seller', sale: relisted });
  });

  it('ignores listings written through the editor and clears a separate listing when a deed is purchased', async () => {
    const { cafe, claim, island, call } = await fixture();
    const forged = { price: 1, sellerId: 'bob', listedRevision: 1 };
    const save = (revision: number) => call<SaveIslandResponse>('bob', '/island/save', {
      revision, grid: island.grid, objects: [{ ...cafe, sale: forged, ownerName: 'bob' }],
    });
    const forgedEdit = await save(island.revision);
    expect(forgedEdit.code).toBe(200);
    expect(forgedEdit.data.island.objects[0].sale).toBeUndefined();
    expect(forgedEdit.data.island.objects[0].ownerName).toBeUndefined();
    const listed = await call<BuildingTradeResponse>('seller', '/building/list', { objectId: cafe.id, price: 100 });
    const sale = listed.data.island.objects[0].sale!;
    const afterEdit = await save(listed.data.island.revision);
    expect(afterEdit.code).toBe(200);
    expect(afterEdit.data.island.objects[0].sale).toEqual(sale);
    const parcel = await call<BuyLandResponse>('seller', '/land/list', { claimId: claim.id, revision: afterEdit.data.island.revision, price: 1200 });
    const sold = await call<BuyLandResponse>('bob', '/land/purchase', { claimId: claim.id, revision: parcel.data.island.revision, price: 1200 });
    expect(sold.code).toBe(200);
    expect(sold.data.island.objects[0].sale).toBeUndefined();
    expect((await call('carol', '/building/purchase', { objectId: cafe.id, ...sale })).code).toBe(409);
  });

  it('requires an established owner on founding lots and resolves old saves without a builder', async () => {
    const { kv, cafe, island, call } = await fixture();
    const old = { ...cafe };
    delete old.owner;
    const offer = { objectId: old.id, price: 150 };
    await storeIsland(kv, { ...island, objects: [old] });
    expect((await call('other', '/building/list', offer)).code).toBe(403);
    expect((await call('seller', '/building/list', offer)).code).toBe(200);
    await storeIsland(kv, { ...island, objects: [old], claims: [] });
    expect((await call('other', '/building/list', offer)).code).toBe(403);
    expect((await call('host', '/business/validate', { objectId: old.id, description: 'coffee' })).code).toBe(403);
    // Recreate an older operating record from before the island stored builder IDs.
    await storeIsland(kv, { ...island, objects: [{ ...old, owner: 'host' }], claims: [] });
    expect((await call('host', '/business/validate', { objectId: old.id, description: 'coffee' })).code).toBe(200);
    await storeIsland(kv, { ...island, objects: [old], claims: [] });
    expect((await call('other', '/building/list', offer)).code).toBe(403);
    expect((await call('host', '/building/list', offer)).code).toBe(200);
  });

  it('withdraws an offer when the seller moves, replaces or removes the listed object', async () => {
    const { cafe, call } = await fixture();
    const property = { objectId: cafe.id, price: 100 };
    for (const edit of ['move', 'replace', 'remove']) {
      const listed = await call<BuildingTradeResponse>('seller', '/building/list', property);
      expect(listed.code).toBe(200);
      const { island } = listed.data;
      const current = island.objects[0];
      const objects = edit === 'remove' ? []
        : [{ ...current, ...(edit === 'move' ? { x: current.x + 1 } : { assetId: 'builtin:cottage' }) }];
      const saved = await call<SaveIslandResponse>('seller', '/island/save', { revision: island.revision, grid: island.grid, objects });
      expect(saved.code).toBe(200);
      expect(saved.data.island.objects[0]?.sale).toBeUndefined();
      const oldOffer = await call('buyer', '/building/purchase', { ...property, listedRevision: current.sale!.listedRevision });
      expect(oldOffer.code).toBe(edit === 'remove' ? 404 : 409);
    }
  });

  it('demolishes only the owned placement and closes its business while retaining the reusable design and land', async () => {
    const { kv, cafe, claim, island, call } = await fixture();
    const made = await call<CreateAssetResponse>('seller', '/assets/create', { prompt: 'ocean view cafe', footprint: [3, 2] });
    expect(made.code).toBe(200);
    const assetId = made.data.asset.id;
    await storeIsland(kv, { ...island, objects: [{ ...cafe, assetId }], latestBuild: { objectId: cafe.id, at: 0, builder: 'seller' } });
    expect((await call('seller', '/business/validate', { objectId: cafe.id, description: 'coffee and cake' })).code).toBe(200);
    const key = businessRecordKey(island.id, cafe.id);
    const before = await kv.get(key);
    expect(before).toBeTruthy();
    const demolition = { revision: island.revision, grid: island.grid, objects: [] };
    expect((await call('bob', '/island/save', demolition)).code).toBe(403);
    expect((await call('seller', '/island/save', { ...demolition, revision: 0 })).code).toBe(409);
    expect(await kv.get(key)).toBe(before);
    const removed = await call<SaveIslandResponse>('seller', '/island/save', demolition);
    expect(removed.code).toBe(200);
    expect(removed.data).toMatchObject({ charged: 0, island: { objects: [], claims: [claim] } });
    expect(removed.data.island.latestBuild).toBeUndefined();
    expect(await kv.get(key)).toBeUndefined();
    expect((await call('seller', '/business/' + cafe.id)).code).toBe(404);
    expect(await ownedAssetIds(kv, 'seller')).toContain(assetId);
  });

  it('loads the last placed custom design from storage to verify its footprint during demolition', async () => {
    const { kv, cafe, island, call } = await fixture();
    const made = await call<CreateAssetResponse>('seller', '/assets/create', { prompt: 'seaside cafe', footprint: [3, 2] });
    expect(made.code).toBe(200);
    // Seed a stored design unknown to this process, as on a fresh Reddit worker.
    const id = 'gen:cold-cafe';
    await kv.set('asset:' + id, JSON.stringify({ ...made.data.asset, id }));
    await storeIsland(kv, { ...island, objects: [{ ...cafe, assetId: id }] });
    expect(getBuiltinAsset(id)).toBeUndefined();
    const removed = await call<SaveIslandResponse>('seller', '/island/save', {
      revision: island.revision, grid: island.grid, objects: [],
    });
    expect(removed.code).toBe(200);
    expect(removed.data.island.objects).toHaveLength(0);
    expect(getBuiltinAsset(id)?.footprint).toEqual([3, 2]);
  });

  it('sells a player-built school without selling its reusable design or turning it into a shop', async () => {
    const { kv, cafe, island, call } = await fixture();
    const design = await call<CreateAssetResponse>('seller', '/assets/create', { prompt: 'A high school with a clock', category: 'building' });
    expect(design.code).toBe(200);
    expect(design.data.asset.community).toBe('school');
    const school = { ...cafe, assetId: design.data.asset.id };
    const other = { ...cafe, id: 'other_cafe', owner: 'bob', x: cafe.x + 5 };
    await storeIsland(kv, { ...island, objects: [school, other] });
    const listing = await call<BuildingTradeResponse>('seller', '/building/list', { objectId: school.id, price: 95 });
    const sale = listing.data.island.objects[0].sale!;
    const purchase = await call<BuildingTradeResponse>('bob', '/building/purchase', { objectId: school.id, price: sale.price, listedRevision: sale.listedRevision });
    expect(purchase.code).toBe(200);
    expect(purchase.data.island.objects[0]).toMatchObject({ assetId: school.assetId, owner: 'bob', ownerName: 'bob' });
    expect(await ownedAssetIds(kv, 'seller')).toContain(school.assetId);
    expect(await ownedAssetIds(kv, 'bob')).not.toContain(school.assetId);
    expect((await call('bob', '/business/validate', { objectId: school.id, description: 'We sell books' })).code).toBe(403);
    const clone = await call<ApiError>('bob', '/island/save', { revision: purchase.data.island.revision, grid: island.grid,
      objects: [...purchase.data.island.objects, { ...school, id: 'another_school', x: school.x + 5 }] });
    expect(clone.code).toBe(403);
    expect(clone.data.message).toContain('designs');
    const replace = await call<ApiError>('bob', '/island/save', { revision: purchase.data.island.revision, grid: island.grid,
      objects: purchase.data.island.objects.map(o => o.id === other.id ? { ...o, assetId: school.assetId } : o) });
    expect(replace.code).toBe(403);
    expect(replace.data.message).toContain('designs');
  });
});
