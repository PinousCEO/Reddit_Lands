import { describe, expect, it } from 'vitest';
import type { ApiError, BuyLandResponse, InitResponse, LandQuoteResponse, SaveIslandRequest } from '../shared/api/contracts';
import { paintTiles, placeObject, removeObject, type EditState } from '../shared/world/editor';
import { LAND_PRICE, MAX_CLAIM_SIDE, MAX_TILES_PER_PLAYER, canClaim, freeTilesLeft, landPriceFor, missingLand, newLandIn, ownsRect } from '../shared/world/land';
import { Terrain, decodeGrid, encodeGrid } from '../shared/world/terrain';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';
import type { RequestContext } from './ports/kv';

/** The real rules: no openBuild. */
const setup = (playtestFunds = false) => {
  const kv = createMemoryKv();
  let user: string | null = 't2_alice';
  const api = createApi({ kv, getContext: (): RequestContext => ({ postId: 't3_land', userId: user, username: user ? user.slice(3) : null, subredditName: 's', playtestFunds }) });
  const post = async (path: string, body: unknown) => {
    const res = await api.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as BuyLandResponse & ApiError };
  };
  const init = async () => (await (await api.request('/init')).json()) as InitResponse;
  const quote = async (rect: { revision: number; x0: number; y0: number; w: number; d: number }) => {
    const response = await api.request('/land/quote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rect) });
    expect(response.status).toBe(200);
    return (await response.json()) as LandQuoteResponse;
  };
  const state = (r: InitResponse): EditState => ({ grid: decodeGrid(r.island.grid), objects: r.island.objects });
  const save = (r: InitResponse, s: EditState) => post('/island/save', { revision: r.island.revision, grid: encodeGrid(s.grid), objects: s.objects } satisfies SaveIslandRequest);
  /** Top-left corner of a w x d block of grass with no structure on or right next to it. */
  const openGrass = (r: InitResponse, w: number, d: number, skip = 0): [number, number] => {
    const s = state(r);
    let n = 0;
    for (let y = 3; y < 36; y++)
      for (let x = 3; x < 36; x++) {
        let ok = true;
        for (let yy = y; yy < y + d && ok; yy++) for (let xx = x; xx < x + w && ok; xx++) if (s.grid.tiles[yy * 40 + xx] !== Terrain.Grass) ok = false;
        if (ok && canClaim(40, s.objects, r.island.claims ?? [], { x0: x, y0: y, w, d }, 't2_probe').ok && n++ >= skip) return [x, y];
      }
    throw new Error('no open grass');
  };
  return { post, quote, init, state, save, openGrass, as: (id: string | null) => (user = id) };
};

describe('buying land', () => {
  it('gives the first land free and charges the quoted district value after that', async () => {
    const t = setup();
    const r = await t.init();
    expect(r.landRules).toBe(true);
    expect(r.island.claims ?? []).toEqual([]);
    const [x, y] = t.openGrass(r, 5, 5);
    const buy = await t.post('/land/buy', { revision: r.island.revision, x0: x, y0: y, w: 5, d: 5 });
    expect(buy.status).toBe(200);
    expect(buy.body.paid).toBe(0);
    expect(buy.body.wallet.balance).toBe(5000);
    expect(buy.body.island.claims).toHaveLength(1);
    expect(buy.body.island.claims?.[0]).toMatchObject({ owner: 't2_alice', ownerName: 'alice', x0: x, y0: y, w: 5, d: 5 });
    expect(ownsRect(buy.body.island.claims ?? [], 't2_alice', { x0: x, y0: y, w: 5, d: 5 })).toBe(true);
    const r2 = await t.init();
    const [x2, y2] = t.openGrass(r2, 2, 2);
    const rect = { revision: r2.island.revision, x0: x2, y0: y2, w: 2, d: 2 };
    const quote = await t.quote(rect);
    expect(quote.price).toBe(quote.appraisal);
    expect(quote.price).toBeGreaterThanOrEqual(4 * LAND_PRICE);
    expect((await t.post('/land/buy', { ...rect, expectedPrice: quote.price - 1 })).status).toBe(409);
    const more = await t.post('/land/buy', { ...rect, expectedPrice: quote.price });
    expect(more.status).toBe(200);
    expect(more.body.paid).toBe(quote.price);
    expect(more.body.wallet.balance).toBe(5000 - quote.price);
    // A purchase the wallet cannot cover is refused and nothing changes.
    let rev = more.body.island.revision;
    let balance = more.body.wallet.balance;
    for (let i = 0; i < 6 && balance >= 9 * LAND_PRICE; i++) {
      const rr = await t.init();
      const [bx, by] = t.openGrass(rr, 3, 3);
      const rect = { revision: rev, x0: bx, y0: by, w: 3, d: 3 };
      const b = await t.post('/land/buy', { ...rect, expectedPrice: (await t.quote(rect)).price });
      if (b.status !== 200) break;
      rev = b.body.island.revision;
      balance = b.body.wallet.balance;
    }
    const rr = await t.init();
    const before = rr.island.claims?.length ?? 0;
    const [bx, by] = t.openGrass(rr, 3, 3);
    const last = { revision: rr.island.revision, x0: bx, y0: by, w: 3, d: 3 };
    const amount = (await t.quote(last)).price;
    expect(balance).toBeLessThan(amount);
    const broke = await t.post('/land/buy', { ...last, expectedPrice: amount });
    expect(broke.status).toBe(402);
    expect((await t.init()).island.claims).toHaveLength(before);
  });

  it('the 25 free tiles can be taken in pieces: 5 x 3 and then 5 x 2 are both free, the next tile is not', async () => {
    const t = setup();
    let r = await t.init();
    const [x, y] = t.openGrass(r, 5, 5);
    const first = await t.post('/land/buy', { revision: r.island.revision, x0: x, y0: y, w: 5, d: 3 });
    expect(first.body.paid).toBe(0);
    const second = await t.post('/land/buy', { revision: first.body.island.revision, x0: x, y0: y + 3, w: 5, d: 2 });
    expect(second.status).toBe(200);
    expect(second.body.paid).toBe(0);
    expect(second.body.wallet.balance).toBe(5000);
    // 25 tiles are used up now: more land is paid for.
    r = await t.init();
    const [x2, y2] = t.openGrass(r, 2, 1);
    const rect = { revision: r.island.revision, x0: x2, y0: y2, w: 2, d: 1 };
    const quote = await t.quote(rect);
    const third = await t.post('/land/buy', { ...rect, expectedPrice: quote.price });
    expect(third.body.paid).toBe(quote.appraisal);
  });

  it('a purchase that goes past the free tiles pays only for the part beyond them', () => {
    const owned = [{ id: 'c', owner: 'u', ownerName: 'u', x0: 2, y0: 2, w: 5, d: 4 }]; // 20 of 25 used
    expect(freeTilesLeft(owned, 'u')).toBe(5);
    expect(landPriceFor(owned, 'u', { x0: 10, y0: 10, w: 3, d: 3 })).toBe(4 * LAND_PRICE);
    expect(landPriceFor(owned, 'u', { x0: 10, y0: 10, w: 5, d: 1 })).toBe(0);
    expect(landPriceFor(owned, 'someone-else', { x0: 10, y0: 10, w: 5, d: 5 })).toBe(0);
  });

  it('refuses oversize, out-of-bounds, overlapping and stale purchases, and land under the founding buildings', async () => {
    const t = setup();
    const r = await t.init();
    const rev = r.island.revision;
    const [x, y] = t.openGrass(r, 2, 2);
    expect((await t.post('/land/buy', { revision: rev, x0: x, y0: y, w: MAX_CLAIM_SIDE + 1, d: 1 })).status).toBe(400);
    expect((await t.post('/land/buy', { revision: rev, x0: x, y0: y, w: 1.5, d: 1 })).status).toBe(400);
    expect((await t.post('/land/buy', { revision: rev, x0: 0, y0: 0, w: 2, d: 2 })).status).toBe(403);
    const cafe = r.island.objects.find((o) => o.assetId === 'builtin:cafe');
    if (!cafe) throw new Error('cafe');
    expect((await t.post('/land/buy', { revision: rev, x0: Math.floor(cafe.x), y0: Math.floor(cafe.z), w: 1, d: 1 })).status).toBe(403);

    const ok = await t.post('/land/buy', { revision: rev, x0: x, y0: y, w: 2, d: 2 });
    expect(ok.status).toBe(200);
    // Bob cannot buy any part of Alice's land.
    t.as('t2_bob');
    const taken = await t.post('/land/buy', { revision: ok.body.island.revision, x0: x + 1, y0: y + 1, w: 2, d: 2 });
    expect(taken.status).toBe(403);
    // Bob's screen still shows the island from before Alice bought (an old revision): free ground next to hers is his to buy all the same.
    const [bx, by] = t.openGrass(ok.body, 2, 2);
    const later = await t.post('/land/buy', { revision: rev, x0: bx, y0: by, w: 2, d: 2 });
    expect(later.status).toBe(200);
    expect(later.body.island.claims).toHaveLength(2);
    t.as(null);
    expect((await t.post('/land/buy', { revision: ok.body.island.revision, x0: x + 3, y0: y, w: 1, d: 1 })).status).toBe(401);
  });

  it('a tester can buy a 12 × 12 parcel in one transaction including the 25 free tiles', async () => {
    const t = setup(true);
    const { island, wallet } = await t.init();
    const rect = { revision: island.revision, x0: 1, y0: 1, w: 12, d: 12 };
    const quote = await t.quote(rect);
    expect(quote.tiles).toHaveLength(144);
    expect(quote.tiles.filter(tile => tile.status === 'free')).toHaveLength(25);
    const sortedValues = quote.tiles.map(tile => tile.value).sort((a, b) => b - a);
    expect(quote.price).toBe(sortedValues.slice(25).reduce((total, value) => total + value, 0));
    const buy = await t.post('/land/buy', { ...rect, expectedPrice: quote.price });
    expect(buy.status).toBe(200);
    expect(buy.body.wallet.balance).toBe(wallet!.balance - quote.price);
    expect(buy.body.island.claims).toHaveLength(1);
    expect(buy.body.island.claims![0]).toMatchObject({ w: 12, d: 12 });
  });

  it('limits how much one player can own', () => {
    const claims = Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, owner: 'u', ownerName: 'u', x0: 2 + i * 5, y0: 2, w: 5, d: 5 }));
    expect(MAX_TILES_PER_PLAYER).toBe(256);
    expect(canClaim(60, [], claims, { x0: 30, y0: 30, w: 7, d: 1 }, 'u')).toEqual({ ok: false, reason: 'limit' });
    expect(canClaim(60, [], claims, { x0: 30, y0: 30, w: 6, d: 1 }, 'u').ok).toBe(true);
  });
});

describe('the land a spot is missing', () => {
  const mine = [{ id: 'c1', owner: 'me', ownerName: 'me', x0: 10, y0: 10, w: 4, d: 4 }];

  it('is nothing when the spot is all on land the player owns', () => {
    expect(missingLand(mine, 'me', { x0: 11, y0: 11, w: 2, d: 2 })).toBeNull();
  });

  it('is the whole spot when it lies next to the land', () => {
    expect(missingLand(mine, 'me', { x0: 14, y0: 10, w: 3, d: 3 })).toEqual({ x0: 14, y0: 10, w: 3, d: 3 });
  });

  it('is only the part sticking out, which can then be bought without touching the land already owned', () => {
    const part = missingLand(mine, 'me', { x0: 12, y0: 10, w: 4, d: 3 });
    expect(part).toEqual({ x0: 14, y0: 10, w: 2, d: 3 });
    expect(part && canClaim(48, [], mine, part, 'me')).toEqual({ ok: true, price: 0, tiles: 6 });
  });

  it('marking land that runs over your own buys and prices only the new tiles', () => {
    // 4 x 3 marked, half of it already owned: 6 new tiles, in one piece next to the old land.
    const marked = { x0: 12, y0: 10, w: 4, d: 3 };
    expect(newLandIn(mine, 'me', marked)).toEqual([{ x0: 14, y0: 10, w: 2, d: 3 }]);
    expect(canClaim(48, [], mine, marked, 'me')).toEqual({ ok: true, price: 0, tiles: 6 });
    // With the free tiles used up, only those 6 are charged.
    const used = [...mine, { id: 'c2', owner: 'me', ownerName: 'me', x0: 30, y0: 30, w: 3, d: 3 }];
    expect(canClaim(48, [], used, marked, 'me')).toEqual({ ok: true, price: 6 * LAND_PRICE, tiles: 6 });
    // An L-shaped rest comes as two pieces; land that is all yours already cannot be bought again.
    expect(newLandIn(mine, 'me', { x0: 13, y0: 13, w: 3, d: 3 })).toEqual([{ x0: 14, y0: 13, w: 2, d: 1 }, { x0: 13, y0: 14, w: 3, d: 2 }]);
    expect(canClaim(48, [], mine, { x0: 11, y0: 11, w: 2, d: 2 }, 'me')).toEqual({ ok: false, reason: 'owned' });
    // Somebody else's land in the rectangle still stops the purchase.
    expect(canClaim(48, [], mine, marked, 'you')).toEqual({ ok: false, reason: 'taken' });
  });

  it('land of somebody else counts as missing, and cannot be bought', () => {
    const part = missingLand(mine, 'you', { x0: 13, y0: 13, w: 2, d: 2 });
    expect(part).toEqual({ x0: 13, y0: 13, w: 2, d: 2 });
    expect(part && canClaim(48, [], mine, part, 'you').ok).toBe(false);
  });
});

describe('building only on your own land', () => {
  it('terrain and objects are accepted on owned land and refused everywhere else', async () => {
    const t = setup();
    let r = await t.init();
    const [x, y] = t.openGrass(r, 3, 3);

    // Without land, nothing can be changed.
    expect((await t.save(r, paintTiles(t.state(r), [[x, y]], Terrain.Sand))).status).toBe(403);
    const tree = placeObject(t.state(r), { id: 'mybench', assetId: 'builtin:bench', x0: x, y0: y, quarterTurns: 0 });
    if (!tree) throw new Error('place');
    expect((await t.save(r, tree)).status).toBe(403);

    await t.post('/land/buy', { revision: r.island.revision, x0: x, y0: y, w: 3, d: 3 });
    r = await t.init();
    // Inside: fine.
    const inside = placeObject(paintTiles(t.state(r), [[x, y]], Terrain.Sand), { id: 'mywell', assetId: 'builtin:well', x0: x + 1, y0: y + 1, quarterTurns: 0 });
    if (!inside) throw new Error('place');
    expect((await t.save(r, inside)).status).toBe(200);
    r = await t.init();
    expect(r.island.objects.find((o) => o.id === 'mywell')?.owner).toBe('t2_alice');

    // One tile outside the boundary: refused, both for terrain and for a building that sticks out.
    expect((await t.save(r, paintTiles(t.state(r), [[x + 3, y]], Terrain.Sand))).status).toBe(403);
    const sticking = placeObject(t.state(r), { id: 'big', assetId: 'builtin:cottage', x0: x + 2, y0: y, quarterTurns: 0 });
    if (sticking) expect((await t.save(r, sticking)).status).toBe(403);

    // Founding buildings and trees elsewhere cannot be removed.
    const cafe = r.island.objects.find((o) => o.assetId === 'builtin:cafe');
    if (!cafe) throw new Error('cafe');
    expect((await t.save(r, removeObject(t.state(r), cafe.id))).status).toBe(403);
  });

  it('another player cannot touch your land or what stands on it, but can build on their own', async () => {
    const t = setup();
    let r = await t.init();
    const [x, y] = t.openGrass(r, 2, 2);
    await t.post('/land/buy', { revision: r.island.revision, x0: x, y0: y, w: 2, d: 2 });
    r = await t.init();
    const built = placeObject(t.state(r), { id: 'alicewell', assetId: 'builtin:well', x0: x, y0: y, quarterTurns: 0 });
    if (!built) throw new Error('place');
    expect((await t.save(r, built)).status).toBe(200);

    t.as('t2_bob');
    r = await t.init();
    expect((await t.save(r, paintTiles(t.state(r), [[x + 1, y + 1]], Terrain.Stone))).status).toBe(403);
    expect((await t.save(r, removeObject(t.state(r), 'alicewell'))).status).toBe(403);
    const [bx, by] = t.openGrass(r, 2, 2);
    expect((await t.post('/land/buy', { revision: r.island.revision, x0: bx, y0: by, w: 2, d: 2 })).status).toBe(200);
    r = await t.init();
    expect(r.island.claims).toHaveLength(2);
    expect((await t.save(r, paintTiles(t.state(r), [[bx, by]], Terrain.Sand))).status).toBe(200);
  });
});
