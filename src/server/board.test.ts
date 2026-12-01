import { describe, expect, it } from 'vitest';
import type { ApiError, BoardClaimResponse, BoardDTO, BusinessResponse, EconomyResponse, InitResponse } from '../shared/api/contracts';
import { getBuiltinAsset } from '../shared/assets/catalog';
import { ISLAND_LEVELS, REQUESTS, REQUEST_KINDS, bonusReward, dayFactor, levelFor, ownerDays, requestKindsFor, requestReward, requestTarget } from '../shared/economy/progress';
import { SLICE_MS, SLICES_PER_DAY } from '../shared/economy/sim';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';
import type { RequestContext } from './ports/kv';
import { setFixtureBuildingOwner } from './testing/buildings';

/** What players work towards: the island's growth, and what is asked of each owner every day. */

describe('the rules', () => {
  it('an island becomes a village, a town and a city as its head count passes each mark', () => {
    expect(levelFor(0)).toBe(0);
    expect(levelFor(49)).toBe(0);
    expect(levelFor(50)).toBe(1);
    expect(levelFor(119)).toBe(2);
    expect(levelFor(600)).toBe(ISLAND_LEVELS.length - 1);
    // Every step asks for more residents and pays a larger grant than the one before.
    for (let i = 1; i < ISLAND_LEVELS.length; i++) {
      expect(ISLAND_LEVELS[i].residents).toBeGreaterThan(ISLAND_LEVELS[i - 1].residents);
      expect(ISLAND_LEVELS[i].grant).toBeGreaterThan(ISLAND_LEVELS[i - 1].grant);
    }
  });

  it('each day asks for something to be built and two different things of the day’s trade, the same for everybody', () => {
    const seen = new Set<string>();
    for (let day = 100; day < 140; day++) {
      const kinds = requestKindsFor(7, day);
      expect(kinds).toEqual(requestKindsFor(7, day));
      expect(kinds).toHaveLength(3);
      expect(kinds[0]).toBe('build');
      expect(new Set(kinds).size).toBe(3);
      for (const kind of kinds) expect(REQUEST_KINDS).toContain(kind);
      seen.add(kinds.join());
    }
    // Days differ from one another.
    expect(seen.size).toBeGreaterThan(5);
  });

  it('a request asks a little more than yesterday on a like day, in round numbers, and never less than the floor', () => {
    const yesterday = { visitors: 212, sales: 96, profit: 430, busiest: 140, variety: 0, build: 0 };
    expect(requestTarget('visitors', null, 1, 1)).toBe(REQUESTS.floor.visitors);
    expect(requestTarget('visitors', yesterday, 1, 1)).toBe(240);
    expect(requestTarget('sales', yesterday, 1, 1)).toBe(110);
    expect(requestTarget('profit', yesterday, 1, 1)).toBe(500);
    // After a festival comes a quiet day: less is asked.
    expect(requestTarget('visitors', yesterday, 0.5, 1)).toBe(120);
    expect(requestTarget('visitors', { ...yesterday, visitors: 3 }, 1, 1)).toBe(REQUESTS.floor.visitors);
    // A shop that sells one thing is asked to sell two; a long menu is asked for four at most.
    expect(requestTarget('variety', yesterday, 1, 1)).toBe(2);
    expect(requestTarget('variety', yesterday, 1, 3)).toBe(3);
    expect(requestTarget('variety', yesterday, 1, 9)).toBe(REQUESTS.varietyMost);
    expect(requestTarget('build', yesterday, 3, 9)).toBe(1);
    // A larger island pays more for the same request.
    expect(requestReward('sales', 0)).toBe(REQUESTS.reward.sales);
    expect(requestReward('sales', 3)).toBeGreaterThan(requestReward('sales', 0));
    expect(bonusReward(2)).toBeGreaterThan(bonusReward(0));
  });
});

it('through the API: requests are met from the real books and paid once; a level reached pays the owners who were there', async () => {
  const kv = createMemoryKv();
  let now = 5000 * SLICES_PER_DAY * SLICE_MS;
  let who = 'alice';
  const api = createApi({ kv, now: () => now, openBuild: () => true, getContext: (): RequestContext => ({ postId: 't3_board', userId: `t2_${who}`, username: who, subredditName: 's' }) });
  const get = async <T>(path: string): Promise<T> => (await (await api.request(path)).json()) as T;
  const post = async (path: string, body: unknown): Promise<Response> => api.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const board = async (): Promise<BoardDTO> => (await get<EconomyResponse>('/economy')).board!;
  const balance = async (): Promise<number> => (await get<EconomyResponse>('/economy')).wallet!.balance;

  const init = await get<InitResponse>('/init');
  const start = init.board!;
  expect(start.level).toBe(levelFor(init.economy.population));
  expect(start.level).toBe(0);
  expect(start.population).toBe(init.economy.population);
  expect(start.requests.map(r => r.id)).toEqual(requestKindsFor(init.island.seed, init.economy.day));
  expect(start.requests.every(r => !r.claimed && r.progress === 0)).toBe(true);
  expect(start.grants).toEqual([]);
  expect(start.resetsInMs).toBeGreaterThan(0);
  expect(start.resetsInMs).toBeLessThanOrEqual(SLICES_PER_DAY * SLICE_MS);

  // Nothing is paid for what has not been done, and only what is on the board can be asked for.
  expect((await post('/board/claim', { what: 'request', id: 'build' })).status).toBe(403);
  expect((await post('/board/claim', { what: 'bonus' })).status).toBe(403);
  expect((await post('/board/claim', { what: 'grant', level: 1 })).status).toBe(403);
  expect((await post('/board/claim', { what: 'request', id: 'nonsense' })).status).toBe(400);
  expect((await post('/board/claim', {})).status).toBe(400);

  // Building something answers the day's building request. It is paid once.
  const cafe = init.island.objects.find(o => o.assetId === 'builtin:cafe')!;
  let built = false;
  for (const [dx, dz] of [[0, -2], [1, -2], [0, 2], [1, 2], [-1, -2], [-1, 2], [-2, 0], [2, 0], [0, 3], [3, 0], [-3, 0], [0, -3]]) {
    const current = (await get<InitResponse>('/init')).island;
    const bench = { id: `bench${dx}_${dz}`, assetId: 'builtin:bench', x: Math.floor(cafe.x) + dx + 0.5, z: Math.floor(cafe.z) + dz + 0.5, rot: 0, scale: 1 };
    if ((await post('/island/save', { revision: current.revision, grid: current.grid, objects: [...current.objects, bench] })).ok) {
      built = true;
      break;
    }
  }
  expect(built, 'a bench could be placed').toBe(true);
  const afterBuild = await board();
  expect(afterBuild.requests[0]).toMatchObject({ id: 'build', progress: 1, target: 1, claimed: false, reward: requestReward('build', 0) });
  const purse = await balance();
  const paid = (await (await post('/board/claim', { what: 'request', id: 'build' })).json()) as BoardClaimResponse;
  expect(paid.paid).toBe(REQUESTS.reward.build);
  expect(paid.wallet.balance).toBe(purse + REQUESTS.reward.build);
  expect(paid.board.requests[0].claimed).toBe(true);
  const again = await post('/board/claim', { what: 'request', id: 'build' });
  expect(again.status).toBe(403);
  expect(((await again.json()) as ApiError).message).toMatch(/already/);
  expect(await balance()).toBe(purse + REQUESTS.reward.build);

  // Alice opens places until the island is a village. Bob is there too, but runs nothing.
  const shops = init.island.objects.filter(o => {
    const def = getBuiltinAsset(o.assetId);
    return def?.category === 'building' && !def.community;
  });
  let level = 0;
  for (const shop of shops) {
    await setFixtureBuildingOwner(kv, init.island.id, shop.id, 't2_alice');
    const opened = (await (await post('/business/validate', { objectId: shop.id, description: 'Coffee, cake and sandwiches' })).json()) as BusinessResponse;
    expect(opened.business).toBeTruthy();
    level = (await board()).level;
    if (level >= 1) break;
  }
  expect(level, 'the island grew into a village').toBe(1);
  const village = await board();
  expect(village.peak).toBeGreaterThanOrEqual(ISLAND_LEVELS[1].residents);
  expect(village.grants).toEqual([{ level: 1, amount: ISLAND_LEVELS[1].grant }]);
  // Rewards are larger on a village.
  expect(village.requests[1].reward).toBe(requestReward(village.requests[1].id, 1));
  who = 'bob';
  expect((await board()).grants).toEqual([]);
  expect((await board()).level).toBe(1);
  expect((await post('/board/claim', { what: 'grant', level: 1 })).status).toBe(403);
  who = 'alice';
  const beforeGrant = await balance();
  const grant = (await (await post('/board/claim', { what: 'grant', level: 1 })).json()) as BoardClaimResponse;
  expect(grant.paid).toBe(ISLAND_LEVELS[1].grant);
  expect(grant.board.grants).toEqual([]);
  expect((await post('/board/claim', { what: 'grant', level: 1 })).status).toBe(403);

  // A day of trade: what was met can be collected, what was not cannot, and all three pay the bonus.
  now += (SLICES_PER_DAY - 3) * SLICE_MS;
  const evening = await get<EconomyResponse>('/economy');
  const days = ownerDays(evening.economy, 't2_alice', true);
  expect(days.today.visitors).toBeGreaterThan(0);
  let met = 1;
  let expected = evening.wallet!.balance;
  for (const request of evening.board!.requests.slice(1)) {
    expect(request.progress).toBe(Math.max(0, Math.round(days.today[request.id])));
    // What is asked was fixed at the first look of the day, before she had opened anything.
    expect(request.target).toBe(requestTarget(request.id, null, 1, 0));
    const response = await post('/board/claim', { what: 'request', id: request.id });
    if (request.progress >= request.target) {
      met++;
      expected += request.reward;
      expect(response.status).toBe(200);
    } else expect(response.status).toBe(403);
  }
  expect(met, 'a day of trade meets at least one request').toBeGreaterThan(1);
  const bonus = await post('/board/claim', { what: 'bonus' });
  if (met === 3) {
    expected += bonusReward(1);
    expect(bonus.status).toBe(200);
    expect((await post('/board/claim', { what: 'bonus' })).status).toBe(403);
  } else expect(bonus.status).toBe(403);
  // Income of the slices in between is not part of this sum: compare at the same moment.
  expect(await balance()).toBe(expected);
  expect(expected).toBeGreaterThan(beforeGrant);

  // The next island day asks anew, measured against yesterday. The level stays.
  now += 5 * SLICE_MS;
  const morning = await get<EconomyResponse>('/economy');
  const next = morning.board!;
  expect(next.day).toBe(evening.board!.day + 1);
  expect(next.level).toBe(1);
  expect(next.requests.map(r => r.id)).toEqual(requestKindsFor(init.island.seed, next.day));
  expect(next.requests.every(r => !r.claimed)).toBe(true);
  expect(next.bonus.claimed).toBe(false);
  const then = ownerDays(morning.economy, 't2_alice', false);
  expect(then.yesterday).not.toBeNull();
  const factor = dayFactor(init.island.seed, next.day);
  for (const request of next.requests) {
    expect(request.target).toBe(requestTarget(request.id, then.yesterday, factor, then.offers));
    if (request.id === 'visitors' || request.id === 'sales' || request.id === 'busiest')
      expect(request.target).toBeGreaterThanOrEqual(Math.ceil(then.yesterday![request.id] * factor * REQUESTS.growth));
  }
  // Yesterday's building does not count today.
  expect(next.requests[0]).toMatchObject({ id: 'build', progress: 0 });
});
