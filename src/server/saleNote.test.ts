import { expect, it } from 'vitest';
import type { BuildingTradeResponse, BuyLandResponse } from '../shared/api/contracts';
import { SLICE_MS } from '../shared/economy/sim';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';
import type { DayCrier } from './services/dayNote';
import { createIsland, storeIsland } from './services/islandService';

const fixture = async (fail = false) => {
  const kv = createMemoryKv();
  const clock = { now: 4_000 * SLICE_MS };
  const made = createIsland('t3_sale', clock.now, 'Mango *Bay*');
  const cafe = { ...made.objects.find(o => o.assetId === 'builtin:cafe')!, x: 15.5, z: 15, rot: 0, owner: 'seller' };
  const claim = { id: 'plot', owner: 'seller', ownerName: 'rowan_x', x0: 13, y0: 13, w: 5, d: 5 };
  const island = { ...made, objects: [cafe], claims: [claim] };
  await storeIsland(kv, island);
  const posted: string[] = [];
  const crier: DayCrier = {
    isMock: false,
    post: async (_post, text) => {
      if (fail) throw new Error('Reddit is having a moment');
      posted.push(text);
      return { id: 't1_x', url: 'https://www.reddit.com/x' };
    },
  };
  const api = createApi({ kv, crier, now: () => clock.now, getContext: req => ({ postId: island.id, userId: req.headers.get('user'), username: 'rowan_x', subredditName: 's' }) });
  const call = async <T>(path: string, input: unknown, user = 'seller') => {
    const r = await api.request(path, { method: 'POST', headers: { user, 'content-type': 'application/json' }, body: JSON.stringify(input) });
    return { code: r.status, data: await r.json() as T };
  };
  return { cafe, claim, clock, posted, call };
};

it('a plot put up for sale is announced once a day in the comments, in plain words', async () => {
  const { claim, clock, posted, call } = await fixture();
  const listed = await call<BuyLandResponse>('/land/list', { claimId: claim.id, revision: 1, price: 700 });
  expect(listed.code).toBe(200);
  expect(posted).toEqual([
    '**rowan\\_x** is selling a 5 × 5 plot on Mango \\*Bay\\* for **700 Coins** · map (13, 13)\n\n*Open the post, then Market → Land, to see it and buy it.*',
  ]);
  expect(posted[0]).not.toMatch(/u\//);

  // Off the market and on again the same day: nothing new to say.
  const off = await call<BuyLandResponse>('/land/unlist', { claimId: claim.id, revision: listed.data.island.revision });
  expect(off.code).toBe(200);
  const again = await call<BuyLandResponse>('/land/list', { claimId: claim.id, revision: off.data.island.revision, price: 650 });
  expect(again.code).toBe(200);
  expect(posted).toHaveLength(1);

  // The next day a new listing is news again.
  const off2 = await call<BuyLandResponse>('/land/unlist', { claimId: claim.id, revision: again.data.island.revision });
  clock.now += 86_400_000;
  expect((await call<BuyLandResponse>('/land/list', { claimId: claim.id, revision: off2.data.island.revision, price: 600 })).code).toBe(200);
  expect(posted).toHaveLength(2);
  expect(posted[1]).toContain('**600 Coins**');

  // Somebody else cannot list it, and nothing is announced for a refused listing.
  expect((await call('/land/list', { claimId: claim.id, revision: 1, price: 1 }, 'mallory')).code).not.toBe(200);
  expect(posted).toHaveLength(2);
});

it('a building put up for sale is announced too, and a failed notice never fails the listing', async () => {
  const { cafe, posted, call } = await fixture();
  const listed = await call<BuildingTradeResponse>('/building/list', { objectId: cafe.id, price: 1500, listedRevision: 1 });
  expect(listed.code).toBe(200);
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatch(/^\*\*rowan\\_x\*\* is selling .+ on Mango \\\*Bay\\\* for \*\*1,500 Coins\*\*/);

  const broken = await fixture(true);
  const still = await broken.call<BuyLandResponse>('/land/list', { claimId: broken.claim.id, revision: 1, price: 700 });
  expect(still.code).toBe(200);
  expect(still.data.island.claims![0].askingPrice).toBe(700);
});
