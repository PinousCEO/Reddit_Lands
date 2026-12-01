import { describe, expect, it } from 'vitest';
import type { InitResponse } from '../shared/api/contracts';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';
import type { RequestContext } from './ports/kv';
import { DAILY, recordDailyVisit, dailyAmount } from './services/dailyService';
import type { KeyValueStore } from './ports/kv';
import { getOrCreateWallet } from './services/walletService';

const DAY = 86_400_000;
const T0 = 20_000 * DAY + 3 * 3_600_000; // some day, 03:00 UTC
const claimDaily = async (kv: KeyValueStore, user: string, now: number) => (await recordDailyVisit(kv, user, now)).gift;

it('offers the tutorial to the first expanded session only, even across posts, retries and concurrent tabs', async () => {
  const kv = createMemoryKv();
  let postId = 't3_one';
  let userId: string | null = 't2_alice';
  const api = createApi({ kv, now: () => T0, getContext: () => ({ postId, userId, username: null, subredditName: 's' }) });
  const init = async (session: string, preview = false): Promise<InitResponse> =>
    (await api.request('/init' + (preview ? '?preview=1' : ''), { headers: { 'x-lands-visit-session': session } })).json();
  expect((await init('feed', true)).firstVisit).toBeUndefined();
  const visits = await Promise.all(['a', 'b'].map(s => init(s)));
  expect(visits.filter(v => v.firstVisit)).toHaveLength(1);
  const firstSession = visits[0].firstVisit ? 'a' : 'b';
  expect((await init(firstSession)).firstVisit).toBe(true);
  postId = 't3_two';
  expect((await init('new-device')).firstVisit).toBeUndefined();
  userId = 't2_bob';
  expect((await init('new-device')).firstVisit).toBe(true);
  userId = 't2_legacy';
  await kv.set('daily:t2_legacy', JSON.stringify({ day: Math.floor(T0 / DAY) - 1, streak: 1 }));
  expect((await init('legacy')).firstVisit).toBeUndefined();
  userId = null;
  expect((await init('anonymous')).firstVisit).toBeUndefined();
});

describe('daily gift', () => {
  it('the first visit gets the starting Coins only; each later day gets a gift once', async () => {
    const kv = createMemoryKv();
    expect(await claimDaily(kv, 'u', T0)).toBeNull();
    expect(await claimDaily(kv, 'u', T0 + 3_600_000)).toBeNull();
    expect((await getOrCreateWallet(kv, 'u')).balance).toBe(5000);

    expect(await claimDaily(kv, 'u', T0 + DAY)).toEqual({ amount: 600, streak: 2 });
    expect(await claimDaily(kv, 'u', T0 + DAY + 60_000)).toBeNull();
    expect((await getOrCreateWallet(kv, 'u')).balance).toBe(5600);
  });

  it('grows with days in a row up to a cap, and starts over after a missed day', async () => {
    const kv = createMemoryKv();
    await claimDaily(kv, 'u', T0);
    const amounts: number[] = [];
    for (let d = 1; d <= 8; d++) amounts.push((await claimDaily(kv, 'u', T0 + d * DAY))?.amount ?? -1);
    expect(amounts).toEqual([600, 700, 800, 900, 1000, 1000, 1000, 1000]);
    expect(dailyAmount(1)).toBe(DAILY.base);
    // Two days away: the streak is gone.
    expect(await claimDaily(kv, 'u', T0 + 11 * DAY)).toEqual({ amount: DAILY.base, streak: 1 });
  });

  it('many requests at once still grant one gift', async () => {
    const kv = createMemoryKv();
    await claimDaily(kv, 'u', T0);
    const results = await Promise.all(Array.from({ length: 6 }, () => claimDaily(kv, 'u', T0 + DAY)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await getOrCreateWallet(kv, 'u')).balance).toBe(5600);
  });

  it('a failed gift can be retried with its full streak and exactly one payment', async () => {
    const kv = createMemoryKv();
    await claimDaily(kv, 'u', T0);
    await getOrCreateWallet(kv, 'u');
    const set = kv.set;
    const commit = kv.compareAndSet;
    kv.set = async (key, value) => {
      if (key === 'wallet:u') throw new Error('Payment unavailable');
      return set(key, value);
    };
    kv.compareAndSet = async (expected, writes, deletes) => {
      if ('wallet:u' in writes) throw new Error('Payment unavailable');
      return commit(expected, writes, deletes);
    };
    await expect(claimDaily(kv, 'u', T0 + DAY)).rejects.toThrow('Payment unavailable');
    expect((await getOrCreateWallet(kv, 'u')).balance).toBe(5000);
    kv.set = set;
    kv.compareAndSet = commit;
    expect(await claimDaily(kv, 'u', T0 + DAY)).toEqual({ amount: 600, streak: 2 });
    expect(await claimDaily(kv, 'u', T0 + DAY)).toBeNull();
    expect((await getOrCreateWallet(kv, 'u')).balance).toBe(5600);
  });

  it('honors an existing daily receipt and resumes the streak on the following day', async () => {
    const kv = createMemoryKv();
    await claimDaily(kv, 'u', T0);
    await kv.set('dailylock:u:' + Math.floor((T0 + DAY) / DAY), '1');
    await kv.set('wallet:u', JSON.stringify({ balance: 5600 }));
    expect(await claimDaily(kv, 'u', T0 + DAY)).toBeNull();
    expect(await claimDaily(kv, 'u', T0 + 2 * DAY)).toEqual({ amount: 700, streak: 3 });
    expect((await getOrCreateWallet(kv, 'u')).balance).toBe(6300);
  });

  it('opening the island the next day reports the gift and the wallet includes it', async () => {
    const kv = createMemoryKv();
    let now = T0;
    const ctx = (): RequestContext => ({ postId: 't3_daily', userId: 't2_alice', username: 'alice', subredditName: 'sub' });
    const api = createApi({ kv, getContext: ctx, now: () => now });
    const init = async () => (await (await api.request('/init')).json()) as InitResponse;
    const first = await init();
    expect(first.daily).toBeUndefined();
    expect(first.wallet?.balance).toBe(5000);
    now += DAY;
    const next = await init();
    expect(next.daily).toEqual({ amount: 600, streak: 2 });
    expect(next.wallet?.balance).toBe(5600);
    expect((await init()).daily).toBeUndefined();
  });
});
