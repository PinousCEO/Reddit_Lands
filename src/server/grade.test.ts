import { expect, it } from 'vitest';
import type { EconomyResponse, GradeResponse, InitResponse } from '../shared/api/contracts';
import { MAX_GRADE, SHOP_GRADES, countSales, freshGrade, gradeAttraction, gradeCost, gradeNeed, mayMoveUp, movedUp, salesSince } from '../shared/economy/grades';
import { TIPS, tipJarSize } from '../shared/economy/progress';
import { SLICE_MS, SLICES_PER_DAY } from '../shared/economy/sim';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';
import type { RequestContext } from './ports/kv';
import { setFixtureBuildingOwner } from './testing/buildings';

it('the rules: the gauge fills with guests served, and only a full gauge lets a shop move up', () => {
  expect(MAX_GRADE).toBe(5);
  for (let grade = 1; grade < MAX_GRADE; grade++) {
    expect(gradeNeed(grade)).toBeGreaterThan(gradeNeed(grade - 1) ?? 0);
    expect(gradeCost(grade)).toBeGreaterThan(gradeCost(grade - 1) ?? 0);
  }
  expect(gradeNeed(MAX_GRADE)).toBeNull();
  expect(gradeCost(MAX_GRADE)).toBeNull();
  expect(gradeAttraction(1)).toBe(0);
  expect(gradeAttraction(3)).toBe(2 * SHOP_GRADES.attraction);
  expect(tipJarSize(1)).toBe(TIPS.jar);
  expect(tipJarSize(4)).toBe(TIPS.jar + 3 * SHOP_GRADES.tipJar);

  // Sales are counted from where the books were last read, across midnight, and never twice.
  expect(salesSince(null, 10, 7, 30)).toBe(37);
  expect(salesSince({ day: 10, sales: 5 }, 10, 12, 30)).toBe(7);
  expect(salesSince({ day: 9, sales: 20 }, 10, 12, 30)).toBe(22);
  expect(salesSince({ day: 7, sales: 20 }, 10, 12, 30)).toBe(42);
  let record = countSales(freshGrade(), 10, 12, 0);
  expect(record).toEqual({ grade: 1, progress: 12, mark: { day: 10, sales: 12 } });
  record = countSales(record, 10, 12, 0);
  expect(record.progress).toBe(12);
  expect(mayMoveUp(record)).toBe(false);
  record = countSales(record, 11, 9, 45);
  expect(record.progress).toBe(12 + 33 + 9);
  expect(mayMoveUp(record)).toBe(true);
  // Moving up empties the gauge; the next star asks for more.
  record = movedUp(record);
  expect(record).toMatchObject({ grade: 2, progress: 0 });
  expect(mayMoveUp(record)).toBe(false);
  // At the top there is nothing left to fill.
  expect(countSales({ grade: MAX_GRADE, progress: 0, mark: null }, 3, 50, 50).progress).toBe(0);
  expect(mayMoveUp({ grade: MAX_GRADE, progress: 99999, mark: null })).toBe(false);
});

it('through the API: a shop earns its second star only with a full gauge and the fee, and then draws more', async () => {
  const kv = createMemoryKv();
  let now = 7000 * SLICES_PER_DAY * SLICE_MS;
  let who = 'alice';
  const api = createApi({ kv, now: () => now, openBuild: () => true, getContext: (): RequestContext => ({ postId: 't3_grade', userId: `t2_${who}`, username: who, subredditName: 's' }) });
  const get = async <T>(path: string): Promise<T> => (await (await api.request(path)).json()) as T;
  const post = (path: string, body: unknown): Promise<Response> => Promise.resolve(api.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  const shop = async () => (await get<EconomyResponse>('/economy')).economy.places.find(p => p.objectId === cafe.id)!;

  const init = await get<InitResponse>('/init');
  const cafe = init.island.objects.find(o => o.assetId === 'builtin:cafe')!;
  await setFixtureBuildingOwner(kv, init.island.id, cafe.id, 't2_alice');
  expect((await post('/business/validate', { objectId: cafe.id, description: 'Coffee, cake and sandwiches' })).ok).toBe(true);
  const opened = await shop();
  expect(opened).toMatchObject({ grade: 1, gradeProgress: 0, gradeNeed: SHOP_GRADES.need[0], gradeCost: SHOP_GRADES.cost[0] });
  const drawAtOne = opened.attraction;
  // An empty gauge: no star, whoever asks.
  expect((await post('/business/grade', { objectId: cafe.id })).status).toBe(403);
  expect((await post('/business/grade', { objectId: 'nothing' })).status).toBe(400);

  // Trade fills the gauge with exactly the guests served; it stops at what the star asks for.
  now += 40 * SLICE_MS;
  const early = await shop();
  expect(early.gradeProgress).toBe(Math.min(SHOP_GRADES.need[0], early.salesToday));
  now += Math.floor(SLICES_PER_DAY / 2) * SLICE_MS;
  const full = await shop();
  expect(full.salesToday).toBeGreaterThan(SHOP_GRADES.need[0]);
  expect(full.gradeProgress).toBe(SHOP_GRADES.need[0]);
  // Looking again counts nothing twice.
  expect((await shop()).gradeProgress).toBe(SHOP_GRADES.need[0]);

  // A visitor cannot move the shop up.
  who = 'bob';
  expect((await post('/business/grade', { objectId: cafe.id })).status).toBe(403);
  who = 'alice';
  const before = (await get<EconomyResponse>('/economy')).wallet!.balance;
  const raised = (await (await post('/business/grade', { objectId: cafe.id })).json()) as GradeResponse;
  expect(raised.grade).toBe(2);
  expect(raised.paid).toBe(SHOP_GRADES.cost[0]);
  expect(raised.wallet.balance).toBe(before - SHOP_GRADES.cost[0]);
  const second = raised.economy.places.find(p => p.objectId === cafe.id)!;
  expect(second).toMatchObject({ grade: 2, gradeProgress: 0, gradeNeed: SHOP_GRADES.need[1], gradeCost: SHOP_GRADES.cost[1] });
  // Better known: its attraction rose by what a star adds.
  expect(second.attraction).toBe(drawAtOne + SHOP_GRADES.attraction);
  // The gauge starts again from nothing: the same sales do not count towards the next star.
  expect((await post('/business/grade', { objectId: cafe.id })).status).toBe(403);
  expect((await shop()).gradeProgress).toBe(0);
  now += 20 * SLICE_MS;
  const after = await shop();
  expect(after.gradeProgress).toBe(after.salesToday - full.salesToday);
});

it('a star cannot be bought without the Coins for it', async () => {
  const kv = createMemoryKv();
  let now = 7100 * SLICES_PER_DAY * SLICE_MS;
  const api = createApi({ kv, now: () => now, openBuild: () => true, getContext: (): RequestContext => ({ postId: 't3_poor', userId: 't2_cara', username: 'cara', subredditName: 's' }) });
  const post = (path: string, body: unknown): Promise<Response> => Promise.resolve(api.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  const init = (await (await api.request('/init')).json()) as InitResponse;
  const cafe = init.island.objects.find(o => o.assetId === 'builtin:cafe')!;
  await setFixtureBuildingOwner(kv, init.island.id, cafe.id, 't2_cara');
  expect((await post('/business/validate', { objectId: cafe.id, description: 'Coffee and cake' })).ok).toBe(true);
  now += Math.floor(SLICES_PER_DAY / 2) * SLICE_MS;
  await api.request('/economy');
  await kv.set('wallet:t2_cara', JSON.stringify({ balance: SHOP_GRADES.cost[0] - 1 }));
  const refused = await post('/business/grade', { objectId: cafe.id });
  expect(refused.status).toBe(402);
  const place = ((await (await api.request('/economy')).json()) as EconomyResponse).economy.places.find(p => p.objectId === cafe.id)!;
  expect(place.grade).toBe(1);
  expect(place.gradeProgress).toBe(SHOP_GRADES.need[0]);
});
