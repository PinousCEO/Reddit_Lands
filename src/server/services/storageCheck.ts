import type { KeyValueStore } from '../ports/kv';
import { withLock } from './lock';

export type StorageCheck = { name: string; ok: boolean; detail?: string };
export type StorageReport = { ok: boolean; ms: number; checks: StorageCheck[] };

/**
 * Exercises the guarantees the game's money and ownership rely on, against the store it is given.
 * It runs on the real Devvit Redis (app upgrade, moderator menu) and against the memory store in tests,
 * and only touches keys under its own prefix, which it removes again.
 */
export const checkStorage = async (kv: KeyValueStore, tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`): Promise<StorageReport> => {
  const started = Date.now();
  const p = `selftest:${tag}:`;
  const used = new Set<string>();
  const k = (name: string): string => {
    used.add(p + name);
    return p + name;
  };
  const checks: StorageCheck[] = [];
  const check = async (name: string, run: () => Promise<string | true>): Promise<void> => {
    try {
      const result = await run();
      checks.push(result === true ? { name, ok: true } : { name, ok: false, detail: result });
    } catch (error) {
      checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  };

  await check('set then get returns the value, a missing key is undefined', async () => {
    await kv.set(k('a'), 'one');
    const [a, none] = [await kv.get(k('a')), await kv.get(k('none'))];
    return a === 'one' && none === undefined ? true : `got ${JSON.stringify([a, none])}`;
  });

  await check('getMany keeps key order and holes', async () => {
    await kv.set(k('b'), 'two');
    const got = await kv.getMany([k('b'), k('none'), k('a')]);
    return got.length === 3 && got[0] === 'two' && got[1] === undefined && got[2] === 'one' ? true : `got ${JSON.stringify(got)}`;
  });

  await check('setIfAbsent writes once', async () => {
    const first = await kv.setIfAbsent(k('nx'), 'first');
    const second = await kv.setIfAbsent(k('nx'), 'second');
    const value = await kv.get(k('nx'));
    return first && !second && value === 'first' ? true : `got ${JSON.stringify([first, second, value])}`;
  });

  await check('incrBy adds and returns the total', async () => {
    const one = await kv.incrBy(k('n'), 5);
    const two = await kv.incrBy(k('n'), -2);
    return one === 5 && two === 3 ? true : `got ${JSON.stringify([one, two])}`;
  });

  await check('compareAndSet writes several keys when everything matches, including an absent key', async () => {
    const done = await kv.compareAndSet({ [k('a')]: 'one', [k('c')]: undefined }, { [k('a')]: 'uno', [k('c')]: 'tres' });
    const got = await kv.getMany([k('a'), k('c')]);
    return done && got[0] === 'uno' && got[1] === 'tres' ? true : `got ${JSON.stringify([done, got])}`;
  });

  await check('compareAndSet refuses and changes nothing when one value differs', async () => {
    const done = await kv.compareAndSet({ [k('a')]: 'uno', [k('c')]: 'stale' }, { [k('a')]: 'x', [k('c')]: 'y' });
    const got = await kv.getMany([k('a'), k('c')]);
    return !done && got[0] === 'uno' && got[1] === 'tres' ? true : `got ${JSON.stringify([done, got])}`;
  });

  await check('compareAndSet refuses when a key expected to be absent exists', async () => {
    const done = await kv.compareAndSet({ [k('c')]: undefined }, { [k('c')]: 'again' });
    const value = await kv.get(k('c'));
    return !done && value === 'tres' ? true : `got ${JSON.stringify([done, value])}`;
  });

  await check('compareAndSet deletes, alone and together with a write', async () => {
    const alone = await kv.compareAndSet({ [k('c')]: 'tres' }, {}, [k('c')]);
    await kv.set(k('d'), 'four');
    const both = await kv.compareAndSet({ [k('d')]: 'four' }, { [k('a')]: 'eins' }, [k('d')]);
    const got = await kv.getMany([k('c'), k('d'), k('a')]);
    return alone && both && got[0] === undefined && got[1] === undefined && got[2] === 'eins' ? true : `got ${JSON.stringify([alone, both, got])}`;
  });

  await check('of several compareAndSet calls racing from the same value exactly one wins', async () => {
    await kv.set(k('race'), '0');
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => kv.compareAndSet({ [k('race')]: '0' }, { [k('race')]: `winner-${i}` })));
    const winners = results.filter(Boolean).length;
    const value = await kv.get(k('race'));
    return winners === 1 && value === `winner-${results.indexOf(true)}` ? true : `winners ${winners}, value ${value}`;
  });

  await check('a lock serializes read-modify-write across concurrent requests', async () => {
    await kv.set(k('count'), '0');
    used.add(`lock:${p}count`);
    await Promise.all(Array.from({ length: 8 }, () => withLock(kv, `${p}count`, async () => {
      const value = Number(await kv.get(k('count')));
      await new Promise((r) => setTimeout(r, 3));
      await kv.set(k('count'), String(value + 1));
    })));
    const [value, lock] = [await kv.get(k('count')), await kv.get(`lock:${p}count`)];
    return value === '8' && lock === undefined ? true : `count ${value}, lock left ${lock}`;
  });

  for (const key of used) await kv.del(key).catch(() => undefined);
  return { ok: checks.every((c) => c.ok), ms: Date.now() - started, checks };
};
