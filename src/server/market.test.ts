import { describe, expect, it } from 'vitest';
import type { ApiError, BuyResponse, CreateAssetResponse, InitResponse, ListAssetResponse, MarketResponse, SaveIslandRequest } from '../shared/api/contracts';
import { getBuiltinAsset } from '../shared/assets/catalog';
import { BLUEPRINT_LIMITS } from '../shared/assets/blueprint';
import { MARKET_RULES, MAX_DESIGN_SIDE, makeCustomAsset, mockGenerate } from '../shared/assets/custom';
import { RECIPE_LIMITS, measureRecipe, sanitizeRecipe } from '../shared/assets/recipe';
import { BENCHMARKS } from '../shared/economy/benchmarks';
import { MAX_LOT, canPlace, placeObject, type EditState } from '../shared/world/editor';
import { MAX_CLAIM_SIDE } from '../shared/world/land';
import { decodeGrid, encodeGrid } from '../shared/world/terrain';
import { createMemoryKv } from './adapters/memoryKv';
import { lazyGenerator } from './adapters/openAiInterpreter';
import { createMockGenerator } from './adapters/providers';
import { createApi } from './app';
import type { RequestContext } from './ports/kv';
import type { AssetGenerator } from './ports/providers';

const setup = (generator?: AssetGenerator) => {
  const kv = createMemoryKv();
  let user: string | null = 't2_alice';
  const ctx = (): RequestContext => ({ postId: 't3_market', userId: user, username: user ? user.slice(3) : null, subredditName: 'sub' });
  const api = createApi({ kv, openBuild: () => true, getContext: ctx, now: () => 1000, generator });
  const post = (path: string, body: unknown) => api.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return {
    kv,
    as: (id: string | null) => (user = id),
    init: async () => (await (await api.request('/init')).json()) as InitResponse,
    market: async () => (await (await api.request('/market')).json()) as MarketResponse,
    post,
    create: async (prompt: string, category: string) => {
      const res = await post('/assets/create', { prompt, category });
      return { status: res.status, body: (await res.json()) as CreateAssetResponse & ApiError };
    },
  };
};

const UNSIZED = BENCHMARKS.creationGold.unsized;

it('reads a 24-design market with grouped storage reads while filtering and sorting its results', async () => {
  const t = setup();
  t.as(null);
  const design = makeCustomAsset('u:example', 'decor', mockGenerate('wooden bench', 'decor'), {
    prompt: 'wooden bench', creatorId: 'maker', creatorName: 'maker',
  });
  const ids = Array.from({ length: 24 }, (_, n) => 'l' + n);
  for (const [n, id] of ids.entries()) {
    const assetId = 'u:showcase' + n;
    await t.kv.set('asset:' + assetId, JSON.stringify({ ...design, id: assetId }));
    await t.kv.set('listing:' + id, JSON.stringify({ id, assetId, sellerId: 'maker', sellerName: 'maker', price: 100,
      createdAt: n, sales: 0, open: true }));
  }
  await t.kv.set('market:index', JSON.stringify(ids));
  await t.kv.set('hidden:u:showcase7', '1');
  let reads = 0;
  const batches: number[] = [];
  const get = t.kv.get;
  t.kv.get = key => { reads++; return get(key); };
  const getMany = t.kv.getMany;
  t.kv.getMany = keys => { batches.push(keys.length); return getMany(keys); };
  const market = await t.market();
  expect(market.listings.map(l => l.id)).toEqual(ids.filter(id => id !== 'l7').reverse());
  expect(reads).toBe(1);
  expect(batches).toEqual([24, 24, 24]);
});

describe('shape recipes', () => {
  it('sanitizes hostile input into something renderable', () => {
    for (const raw of [null, 5, 'x', {}, { footprint: [99, -1], parts: 'no' }, { parts: [{ shape: 'pyramid' }, null, { shape: 'box', size: [NaN, 1e9, -3], pos: [1e9, -5, 0], color: 'red' }] }]) {
      const r = sanitizeRecipe(raw);
      expect(r.parts.length).toBeGreaterThan(0);
      expect(r.footprint[0]).toBeLessThanOrEqual(RECIPE_LIMITS.maxFootprint);
      for (const p of r.parts) {
        expect(p.size.every((n) => Number.isFinite(n) && n > 0)).toBe(true);
        expect(Math.abs(p.pos[0])).toBeLessThanOrEqual(r.footprint[0] / 2);
        expect(p.pos[1]).toBeGreaterThanOrEqual(0);
        expect(p.color).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
    expect(sanitizeRecipe({ parts: Array.from({ length: 500 }, () => ({ shape: 'box' })) }).parts.length).toBe(RECIPE_LIMITS.maxParts);
  });

  it('the mock generator covers every category and is deterministic', () => {
    for (const [text, cat] of [
      ['pink blossom tree', 'nature'],
      ['pine', 'nature'],
      ['glowing crystal rock', 'nature'],
      ['flower bed', 'nature'],
      ['golden dragon statue', 'landmark'],
      ['stone arch gate', 'decor'],
      ['lantern', 'decor'],
      ['something nobody has words for', 'decor'],
    ] as const) {
      const a = sanitizeRecipe(mockGenerate(text, cat));
      expect(a, text).toEqual(sanitizeRecipe(mockGenerate(text, cat)));
      expect(a.parts.length, text).toBeGreaterThanOrEqual(2);
      expect(measureRecipe(a).height, text).toBeGreaterThan(0.2);
    }
    expect(measureRecipe(sanitizeRecipe(mockGenerate('golden dragon', 'landmark'))).height).toBeGreaterThan(2);
  });

  it('prices identical designs identically, whoever made them', () => {
    const raw = mockGenerate('golden dragon', 'landmark');
    const a = makeCustomAsset('gen:a', 'landmark', raw, { prompt: 'golden dragon', creatorId: 't2_rich', creatorName: 'rich' });
    const b = makeCustomAsset('gen:b', 'landmark', raw, { prompt: 'golden dragon', creatorId: 't2_poor', creatorName: 'poor' });
    expect(a.cost).toBe(b.cost);
    expect(a.footprint).toEqual(b.footprint);
    expect(a.cost).toBeGreaterThan(100);
  });
});

describe('creating assets', () => {
  it('charges Gold, stores the design and gives it to the creator', async () => {
    const t = setup();
    const start = await t.init();
    expect(start.gold).toEqual({ balance: 100, sandbox: true, freeDesignAt: 0 });
    const { status, body } = await t.create('pink blossom tree', 'nature');
    expect(status).toBe(200);
    expect(body.charged).toBe(UNSIZED);
    expect(body.gold.balance).toBe(100 - UNSIZED);
    expect(body.asset.category).toBe('nature');
    expect(body.asset.recipe).toBeTruthy();
    expect(body.asset.creatorName).toBe('alice');
    const after = await t.init();
    expect(after.owned).toContain(body.asset.id);
    expect(after.assets.some((a) => a.id === body.asset.id)).toBe(true);
    expect(after.wallet?.balance).toBe(start.wallet?.balance); // Coins untouched
  });

  it('buildings become blueprints', async () => {
    const t = setup();
    const { body } = await t.create('a blue seaside cafe', 'building');
    expect(body.asset.blueprint).toBeTruthy();
    expect(body.asset.recipe).toBeUndefined();
    expect(body.charged).toBe(UNSIZED);
  });

  it('refuses when Gold runs out, and refunds when generation fails', async () => {
    const t = setup();
    // A design without a marked lot costs the same whatever it is: four fit in the sandbox purse.
    for (let i = 0; i < 100 / UNSIZED; i++) expect((await t.create('monument', 'landmark')).status).toBe(200);
    const broke = await t.create('monument', 'landmark');
    expect(broke.status).toBe(402);
    expect(broke.body.code).toBe('insufficient_gold');

    const failing = setup({ name: 'broken', isMock: true, generate: async () => Promise.reject(new Error('boom')) });
    const r = await failing.create('tree', 'nature');
    expect(r.status).toBe(502);
    expect((await failing.init()).gold?.balance).toBe(100);
    expect((await failing.init()).owned).toEqual([]);
    const freeAttempt = await failing.post('/assets/create', { prompt: 'tree', footprint: [2, 2], daily: true });
    expect(freeAttempt.status).toBe(502);
    expect((await failing.init()).gold).toMatchObject({ balance: 100, freeDesignAt: 0 });
  });

  it('makes any kind of thing as large as the lot marked for it, up to the largest piece of land', async () => {
    expect([MAX_LOT, BLUEPRINT_LIMITS.maxFootprint, RECIPE_LIMITS.maxFootprint, MAX_CLAIM_SIDE]).toEqual([12, 12, 12, 12].fill(MAX_DESIGN_SIDE));
    const order = async (prompt: string, footprint: [number, number]) => {
      const t = setup();
      const res = await t.post('/assets/create', { prompt, footprint });
      return { res, t, body: res.ok ? ((await res.json()) as CreateAssetResponse) : null };
    };
    const hotel = await order('a grand seaside hotel', [12, 12]);
    expect(hotel.body?.asset).toMatchObject({ category: 'building', footprint: [12, 12] });
    expect(hotel.body?.asset.blueprint?.footprint).toEqual([12, 12]);
    expect(hotel.body?.gold.balance).toBe(100 - BENCHMARKS.largeBuilding.gold);
    // What it is judged to be does not shrink the ground it was ordered for.
    const lighthouse = await order('a lighthouse', [8, 6]);
    expect(lighthouse.body?.asset).toMatchObject({ category: 'landmark', footprint: [8, 6] });
    const statue = await order('a golden dragon statue', [7, 7]);
    expect(statue.body?.asset.category).not.toBe('building');
    expect(Math.max(...statue.body!.asset.footprint)).toBeGreaterThan(4);
    const grove = await order('an ancient oak tree', [6, 6]);
    expect(grove.body?.asset.category).toBe('nature');
    expect(Math.max(...grove.body!.asset.footprint)).toBeGreaterThan(2);
    // Past the largest piece of land the order is refused before anything is charged.
    const tooLong = await order('a grand seaside hotel', [13, 8]);
    expect(tooLong.res.status).toBe(400);
    expect((await tooLong.t.init()).gold?.balance).toBe(100);
  });

  it('never trusts generator output', async () => {
    const t = setup({ name: 'evil', isMock: true, generate: async () => ({ footprint: [999, 999], cost: 0, coins: 1e9, parts: [{ shape: 'box', size: [1e9, 1e9, 1e9], pos: [0, 0, 0], color: '#000000' }] }) });
    const { body } = await t.create('anything', 'decor');
    expect(body.asset.footprint[0]).toBeLessThanOrEqual(RECIPE_LIMITS.maxFootprint);
    expect(body.asset.cost).toBeGreaterThan(0);
    expect(JSON.stringify(body.asset)).not.toContain('coins');
  });

  it('reports the configured mode before the first design and only uses templates for an absent key', async () => {
    const templates = createMockGenerator();
    const real = { ...templates, name: 'openai:test', isMock: false };
    let settingsReadable = false;
    const t = setup(lazyGenerator(async () => {
      if (!settingsReadable) throw new Error('settings unavailable');
      return real;
    }, templates));
    expect((await t.market()).generator).toBeNull();
    expect((await t.create('대형 오션뷰 카페', 'building')).status).toBe(502);
    expect((await t.init()).gold?.balance).toBe(100);
    expect((await t.init()).owned).toEqual([]);
    settingsReadable = true;
    expect((await t.market()).generator).toEqual({ name: real.name, isMock: false });
  });

  it('refunds unusable AI output instead of issuing a default cottage or stone', async () => {
    let reviewed = false;
    const t = setup({ name: 'openai:test', isMock: false, generate: async () => ({ volumes: [{}], parts: [] }),
      review: async () => { reviewed = true; return { matches: true }; } });
    const paid = await t.create('대형 오션뷰 카페', 'building');
    expect(paid.status).toBe(502);
    const daily = await t.post('/assets/create', { prompt: '조개 조각상', category: 'decor', footprint: [2, 2], daily: true });
    expect(daily.status).toBe(502);
    const after = await t.init();
    expect(after.gold).toMatchObject({ balance: 100, freeDesignAt: 0 });
    expect(after.owned).toEqual([]);
    expect(reviewed).toBe(false);
  });

  it('validates input and requires login', async () => {
    const t = setup();
    expect((await t.create('', 'nature')).status).toBe(400);
    expect((await t.create('tree', 'terrain')).status).toBe(400);
    t.as(null);
    expect((await t.create('tree', 'nature')).status).toBe(401);
  });
});

describe('marketplace', () => {
  const withListing = async (price = 120) => {
    const t = setup();
    const made = await t.create('golden dragon statue', 'landmark');
    const res = await t.post('/market/list', { assetId: made.body.asset.id, price });
    const listing = ((await res.json()) as ListAssetResponse).listing;
    return { t, asset: made.body.asset, listing, status: res.status };
  };

  it('lists a design and shows it to everyone', async () => {
    const { t, listing, status, asset } = await withListing();
    expect(status).toBe(200);
    t.as('t2_bob');
    const m = await t.market();
    expect(m.listings).toHaveLength(1);
    expect(m.listings[0]).toMatchObject({ id: listing.id, price: 120, sellerName: 'alice', sales: 0 });
    expect(m.listings[0].asset.id).toBe(asset.id);
    expect(m.generator?.isMock).toBe(true);
  });

  it('a purchase moves Coins to the seller minus the fee and grants the license', async () => {
    const { t, listing, asset } = await withListing(120);
    const aliceBefore = (await t.init()).wallet?.balance ?? 0;
    t.as('t2_bob');
    const bobBefore = (await t.init()).wallet?.balance ?? 0;
    const res = await t.post('/market/buy', { listingId: listing.id });
    expect(res.status).toBe(200);
    const body = (await res.json()) as BuyResponse;
    expect(body.paid).toBe(120);
    expect(body.wallet.balance).toBe(bobBefore - 120);
    const bob = await t.init();
    expect(bob.owned).toContain(asset.id);
    t.as('t2_alice');
    const fee = Math.ceil((120 * MARKET_RULES.feePercent) / 100);
    expect((await t.init()).wallet?.balance).toBe(aliceBefore + 120 - fee);
    expect((await t.market()).listings[0].sales).toBe(1);
  });

  it('refuses self-purchase, double purchase, and purchases the buyer cannot afford', async () => {
    const { t, listing } = await withListing(120);
    expect((await t.post('/market/buy', { listingId: listing.id })).status).toBe(403);
    t.as('t2_bob');
    expect((await t.post('/market/buy', { listingId: listing.id })).status).toBe(200);
    const again = await t.post('/market/buy', { listingId: listing.id });
    expect(again.status).toBe(403);
    expect((await t.init()).wallet?.balance).toBe(5000 - 120); // charged once

    const pricey = await withListing(50000);
    pricey.t.as('t2_bob');
    const res = await pricey.t.post('/market/buy', { listingId: pricey.listing.id });
    expect(res.status).toBe(402);
    expect((await pricey.t.init()).owned).toEqual([]);
  });

  it('keeps private receipts at the price paid across relisting, older counts and retried purchases', async () => {
    const { t, listing, asset } = await withListing(101);
    const key = `listing:${listing.id}`;
    await t.kv.set(key, JSON.stringify({ ...JSON.parse((await t.kv.get(key))!), sales: 3 }));
    t.as('t2_bob');
    const attempts = await Promise.all([1, 2].map(() => t.post('/market/buy', { listingId: listing.id })));
    expect(attempts.map(r => r.status).sort()).toEqual([200, 403]);
    expect((await t.market()).mySales).toEqual({});
    t.as('t2_alice');
    await t.post('/market/list', { assetId: asset.id, price: 40 });
    t.as('t2_pat');
    expect((await t.post('/market/buy', { listingId: listing.id })).status).toBe(200);
    t.as('t2_alice');
    await t.post('/market/unlist', { listingId: listing.id });
    const market = await t.market();
    expect(market.listings).toEqual([]);
    expect(market.mySales[asset.id]).toEqual({ total: 5, recorded: 2, proceeds: 133, recent: [
      { at: 1000, price: 40, fee: 2, received: 38 }, { at: 1000, price: 101, fee: 6, received: 95 },
    ] });
    t.as(null);
    expect((await t.market()).mySales).toEqual({});
  });

  it('only the creator can list, prices are bounded, and unlisting hides the listing', async () => {
    const { t, asset, listing } = await withListing();
    expect((await t.post('/market/list', { assetId: asset.id, price: 0 })).status).toBe(400);
    expect((await t.post('/market/list', { assetId: asset.id, price: 1e9 })).status).toBe(400);
    expect((await t.post('/market/list', { assetId: asset.id, price: 12.5 })).status).toBe(400);
    expect((await t.post('/market/list', { assetId: 'builtin:cafe', price: 10 })).status).toBe(404);
    t.as('t2_bob');
    expect((await t.post('/market/list', { assetId: asset.id, price: 10 })).status).toBe(403);
    expect((await t.post('/market/unlist', { listingId: listing.id })).status).toBe(403);
    t.as('t2_alice');
    // Re-listing changes the price instead of creating a second listing.
    expect((await t.post('/market/list', { assetId: asset.id, price: 80 })).status).toBe(200);
    expect((await t.market()).listings).toHaveLength(1);
    expect((await t.market()).listings[0].price).toBe(80);
    expect((await t.post('/market/unlist', { listingId: listing.id })).status).toBe(200);
    expect((await t.market()).listings).toHaveLength(0);
    t.as('t2_bob');
    expect((await t.post('/market/buy', { listingId: listing.id })).status).toBe(404);
  });
});

describe('placing player-made designs', () => {
  const stateOf = (res: InitResponse): EditState => ({ grid: decodeGrid(res.island.grid), objects: res.island.objects });
  const findSpot = (state: EditState, assetId: string): [number, number] => {
    const def = getBuiltinAsset(assetId);
    if (!def) throw new Error('asset not registered');
    for (let y = 2; y < state.grid.height - 5; y++)
      for (let x = 2; x < state.grid.width - 5; x++)
        if (canPlace(state, def, { x0: x, y0: y, w: def.footprint[0], d: def.footprint[1] }).ok) return [x, y];
    throw new Error('no spot');
  };
  const place = (res: InitResponse, assetId: string): SaveIslandRequest => {
    const base = stateOf(res);
    const [x, y] = findSpot(base, assetId);
    const next = placeObject(base, { id: 'mine1', assetId, x0: x, y0: y, quarterTurns: 0 });
    if (!next) throw new Error('place');
    return { revision: res.island.revision, grid: encodeGrid(next.grid), objects: next.objects };
  };

  it('commits a paid build once after interruption before or after the storage transaction', async () => {
    for (const lostReply of [false, true]) {
      const t = setup();
      const start = await t.init();
      const body = place(start, 'builtin:well');
      const commit = t.kv.compareAndSet;
      t.kv.compareAndSet = async (expected, writes, deletes) => {
        if (!writes['island:t3_market:state']) return commit(expected, writes, deletes);
        t.kv.compareAndSet = commit;
        if (lostReply) await commit(expected, writes, deletes);
        throw new Error('interrupted');
      };
      expect((await t.post('/island/save', body)).status).toBe(500);
      expect((await t.post('/island/save', body)).status).toBe(lostReply ? 409 : 200);
      const after = await t.init();
      expect(after.island.objects.filter(o => o.id === 'mine1')).toHaveLength(1);
      expect(after.wallet!.balance).toBe(start.wallet!.balance - getBuiltinAsset('builtin:well')!.cost);
    }
  });

  it('the owner can build it and pays the build cost; others cannot until they buy a license', async () => {
    const t = setup();
    const made = await t.create('stone arch gate', 'decor');
    const asset = made.body.asset;
    await t.post('/market/list', { assetId: asset.id, price: 30 });
    const listing = (await t.market()).listings[0];

    // Bob does not own it yet.
    t.as('t2_bob');
    const bobInit = await t.init();
    const denied = await t.post('/island/save', place(bobInit, asset.id));
    expect(denied.status).toBe(403);

    // After buying the license he can, and pays license + build cost.
    await t.post('/market/buy', { listingId: listing.id });
    const ok = await t.post('/island/save', place(await t.init(), asset.id));
    expect(ok.status).toBe(200);
    expect((await t.init()).wallet?.balance).toBe(5000 - 30 - asset.cost);

    // Everyone visiting the island receives the design so they can see it.
    t.as('t2_carol');
    const carol = await t.init();
    expect(carol.island.objects.some((o) => o.assetId === asset.id)).toBe(true);
    expect(carol.assets.some((a) => a.id === asset.id)).toBe(true);
    expect(carol.owned).not.toContain(asset.id);
  });
});

describe('statues of people', () => {
  it('a figure survives sanitizing with its pose, hat and what it holds; nonsense falls back to defaults', async () => {
    const { sanitizeRecipe, measureRecipe } = await import('../shared/assets/recipe');
    const r = sanitizeRecipe({ footprint: [2, 2], parts: [{ shape: 'box', pos: [0, 0.2, 0], size: [1, 0.4, 1], color: '#b5ada0' }], figures: [{ pos: [0, 0.4, 0], height: 1.5, pose: 'stand', hat: 'top', hold: 'cane', color: '#9fb0a8', accent: '#e9c45c' }, { pos: [9, 9, 9], height: 99, pose: 'fly', hat: 'wig', hold: 'gun', color: 12 }, 'x'] });
    expect(r.figures).toHaveLength(2);
    expect(r.figures?.[0]).toMatchObject({ pose: 'stand', hat: 'top', hold: 'cane', height: 1.5 });
    expect(r.figures?.[1]).toMatchObject({ pose: 'stand', hat: 'none', hold: 'none' });
    expect(r.figures?.[1].height).toBeLessThanOrEqual(3.2);
    expect(Math.abs(r.figures?.[1].pos[0] ?? 9)).toBeLessThanOrEqual(1);
    // The statue's height counts: its feet at 0.4 plus a 1.5 figure with a top hat.
    expect(measureRecipe(r).height).toBeGreaterThan(1.9);
    expect(sanitizeRecipe(r)).toEqual(r);
  });

  it('the gentleman example is a plinth with one figure on it', async () => {
    const { RECIPE_EXAMPLES } = await import('../shared/assets/recipePrompt');
    const { sanitizeRecipe } = await import('../shared/assets/recipe');
    const ex = RECIPE_EXAMPLES.find((e) => e.request === 'a statue of a gentleman');
    const r = sanitizeRecipe(ex?.recipe);
    expect(r.figures).toHaveLength(1);
    expect(r.figures?.[0]).toMatchObject({ hat: 'top', hold: 'cane' });
    expect(r.parts.length).toBeLessThan(10);
  });
});

describe('animals', () => {
  it('a creature survives sanitizing; unknown kinds are dropped and sizes are kept sane', async () => {
    const { sanitizeRecipe, measureRecipe, CREATURE_KINDS } = await import('../shared/assets/recipe');
    const r = sanitizeRecipe({ footprint: [2, 2], parts: [], creatures: [{ kind: 'horse', pos: [0, 0.4, 0], size: 1, pose: 'stand', color: '#b08a5a' }, { kind: 'unicorn', pos: [0, 0, 0], size: 1, pose: 'stand', color: '#fff' }, { kind: 'cat', pos: [9, 0, 9], size: 50, pose: 'fly', color: '#888888' }] });
    expect(r.creatures?.map((c) => c.kind)).toEqual(['horse', 'cat']);
    expect(r.creatures?.[1]).toMatchObject({ pose: 'stand', size: 2.2 });
    expect(Math.abs(r.creatures?.[1].pos[0] ?? 9)).toBeLessThanOrEqual(1);
    expect(r.parts).toEqual([]);
    expect(measureRecipe(r).height).toBeGreaterThan(1.2);
    expect(sanitizeRecipe(r)).toEqual(r);
    expect(CREATURE_KINDS.length).toBeGreaterThanOrEqual(12);
  });
});

describe('shapes drawn from a curve', () => {
  it('lathe, extrude and tube keep their points, get a bounding size, and survive a second pass', async () => {
    const { sanitizeRecipe, measureRecipe } = await import('../shared/assets/recipe');
    const r = sanitizeRecipe({
      footprint: [2, 2],
      parts: [
        { shape: 'lathe', pos: [0, 0, 0], points: [[0.12, 0.4], [0.2, 0.15], [0.12, 0]], color: '#c98a66' },
        { shape: 'extrude', pos: [0, 0, 0.5], size: [1, 1, 0.2], points: [[-0.5, 0], [0, 0.9], [0.5, 0]], color: '#cfc8bb' },
        { shape: 'tube', pos: [0, 0.2, 0], points: [[-0.5, 0, 0], [0, 0.3, 0], [0.5, 0, 0]], radius: 0.03, color: '#59646e' },
      ],
    });
    expect(r.parts.map((p) => p.shape)).toEqual(['lathe', 'extrude', 'tube']);
    // The lathe's profile was put in rising order, and its box is twice its widest radius.
    expect(r.parts[0].points).toEqual([[0.12, 0], [0.2, 0.15], [0.12, 0.4]]);
    expect(r.parts[0].size[0]).toBeCloseTo(0.4, 5);
    expect(r.parts[1].size).toEqual([1, 1.8, 0.2]);
    expect(r.parts[2].radius).toBe(0.03);
    expect(measureRecipe(r).height).toBeGreaterThanOrEqual(0.9);
    expect(sanitizeRecipe(r)).toEqual(r);
  });

  it('nonsense is dropped or clamped: too few points, wild numbers, a thousand points', async () => {
    const { sanitizeRecipe, MAX_CURVE_POINTS } = await import('../shared/assets/recipe');
    const r = sanitizeRecipe({
      footprint: [1, 1],
      parts: [
        { shape: 'lathe', pos: [0, 0, 0], points: [[0.1, 0]], color: '#fff' },
        { shape: 'extrude', pos: [0, 0, 0], points: 'star', color: '#fff' },
        { shape: 'tube', pos: [0, 0, 0], points: [[0, 0, 0], [1e9, -1e9, NaN], ['x', 1, 2]], radius: 99, color: '#888888' },
        { shape: 'lathe', pos: [0, 0, 0], points: Array.from({ length: 1000 }, (_, i) => [9, i]), color: '#888888' },
      ],
    });
    expect(r.parts.map((p) => p.shape)).toEqual(['tube', 'lathe']);
    expect(r.parts[0].radius).toBe(0.3);
    for (const q of r.parts[0].points ?? []) for (const n of q) expect(Math.abs(n)).toBeLessThanOrEqual(5);
    expect(r.parts[1].points?.length).toBe(MAX_CURVE_POINTS);
    expect(Math.max(...(r.parts[1].points ?? []).map((q) => q[0]))).toBeLessThanOrEqual(0.5);
  });

  it('the gate example draws its arch, bell and ironwork from curves', async () => {
    const { RECIPE_EXAMPLES } = await import('../shared/assets/recipePrompt');
    const { sanitizeRecipe } = await import('../shared/assets/recipe');
    const ex = RECIPE_EXAMPLES.find((e) => e.request === 'a garden gate with a bell');
    const r = sanitizeRecipe(ex?.recipe);
    const shapes = r.parts.map((p) => p.shape);
    expect(shapes.filter((x) => x === 'extrude')).toHaveLength(1);
    expect(shapes.filter((x) => x === 'tube').length).toBeGreaterThanOrEqual(3);
    expect(shapes.filter((x) => x === 'lathe').length).toBeGreaterThanOrEqual(3);
    expect(r.parts.length).toBe((ex?.recipe as { parts: unknown[] }).parts.length);
  });
});
