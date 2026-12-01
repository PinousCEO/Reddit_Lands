import { expect, it } from 'vitest';
import type { EconomyResponse, InitResponse, TipsCollectResponse } from '../shared/api/contracts';
import { TIPS, emptiedTips, rollTips, tipJar, tipsOn } from '../shared/economy/progress';
import { SLICE_MS, SLICES_PER_DAY } from '../shared/economy/sim';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';
import type { RequestContext } from './ports/kv';
import { setFixtureBuildingOwner } from './testing/buildings';

it('the rules: a jar fills from a shop’s takings, holds only so much, and loses what did not fit when emptied', () => {
  expect(tipsOn(0)).toBe(0);
  expect(tipsOn(459)).toBe(45);
  const fresh = rollTips(null, 10);
  expect(tipJar(fresh, 300, 0)).toBe(30);
  expect(tipJar(fresh, 300, 500)).toBe(80);
  // A full jar takes no more.
  expect(tipJar(fresh, 5000, 5000)).toBe(TIPS.jar);
  // Emptied: everything left so far counts as taken, so only later sales fill it again.
  const emptied = emptiedTips(10, 5000, 5000);
  expect(tipJar(emptied, 5000, 5000)).toBe(0);
  expect(tipJar(emptied, 5200, 5000)).toBe(20);
  // At midnight today's become yesterday's; a record two days old is forgotten.
  expect(rollTips({ day: 10, today: 40, yesterday: 7 }, 11)).toEqual({ day: 11, today: 0, yesterday: 40 });
  expect(rollTips({ day: 10, today: 40, yesterday: 7 }, 12)).toEqual({ day: 12, today: 0, yesterday: 0 });
  expect(tipJar(rollTips({ day: 10, today: 40, yesterday: 7 }, 11), 100, 600)).toBe(10 + 20);
});

it('through the API: guests leave tips at an open shop and its owner, nobody else, collects them once', async () => {
  const kv = createMemoryKv();
  let now = 6000 * SLICES_PER_DAY * SLICE_MS;
  let who = 'alice';
  const api = createApi({ kv, now: () => now, openBuild: () => true, getContext: (): RequestContext => ({ postId: 't3_tips', userId: `t2_${who}`, username: who, subredditName: 's' }) });
  const get = async <T>(path: string): Promise<T> => (await (await api.request(path)).json()) as T;
  const post = (path: string, body: unknown): Promise<Response> => Promise.resolve(api.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));

  const init = await get<InitResponse>('/init');
  expect(init.tips).toEqual({});
  const cafe = init.island.objects.find(o => o.assetId === 'builtin:cafe')!;
  await setFixtureBuildingOwner(kv, init.island.id, cafe.id, 't2_alice');
  expect((await post('/business/validate', { objectId: cafe.id, description: 'Coffee, cake and sandwiches' })).ok).toBe(true);
  // Nothing sold yet: nothing to collect.
  expect((await get<EconomyResponse>('/economy')).tips).toEqual({});
  expect((await post('/tips/collect', { objectId: cafe.id })).status).toBe(403);

  now += Math.floor(SLICES_PER_DAY / 2) * SLICE_MS;
  const noon = await get<EconomyResponse>('/economy');
  const place = noon.economy.places.find(p => p.objectId === cafe.id)!;
  expect(place.revenueToday).toBeGreaterThan(0);
  const waiting = Math.min(TIPS.jar, tipsOn(place.revenueToday));
  expect(waiting).toBeGreaterThan(0);
  expect(noon.tips).toEqual({ [cafe.id]: waiting });

  // A visitor sees no jar and cannot empty the owner's.
  who = 'bob';
  expect((await get<EconomyResponse>('/economy')).tips).toEqual({});
  expect((await post('/tips/collect', { objectId: cafe.id })).status).toBe(403);
  who = 'alice';
  expect((await post('/tips/collect', { objectId: 'nothing' })).status).toBe(400);

  const before = noon.wallet!.balance;
  const paid = (await (await post('/tips/collect', { objectId: cafe.id })).json()) as TipsCollectResponse;
  expect(paid.paid).toBe(waiting);
  expect(paid.wallet.balance).toBe(before + waiting);
  expect(paid.tips).toEqual({});
  expect((await post('/tips/collect', { objectId: cafe.id })).status).toBe(403);
  expect((await get<EconomyResponse>('/economy')).wallet!.balance).toBe(before + waiting);

  // The next day yesterday's uncollected tips are still there, together with today's, up to what the jar holds.
  now += Math.floor(SLICES_PER_DAY * 0.75) * SLICE_MS;
  const later = await get<EconomyResponse>('/economy');
  const then = later.economy.places.find(p => p.objectId === cafe.id)!;
  expect(later.economy.day).toBe(noon.economy.day + 1);
  const expected = Math.min(TIPS.jar, tipsOn(then.revenueToday) + Math.max(0, tipsOn(then.revenueYesterday) - tipsOn(place.revenueToday)));
  expect(expected).toBeGreaterThan(0);
  expect(later.tips).toEqual({ [cafe.id]: expected });
});
