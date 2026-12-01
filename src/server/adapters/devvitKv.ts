import { redis } from '@devvit/web/server';
import type { KeyValueStore } from '../ports/kv';

/** Devvit Redis. Data is scoped to the app installation, i.e. one subreddit. */
export const createDevvitKv = (): KeyValueStore => ({
  get: async (key) => (await redis.get(key)) ?? undefined,
  getMany: async (keys) => {
    const values: (string | undefined)[] = [];
    // Asset definitions can contain full model geometry. Bound each bridge response.
    for (let start = 0; start < keys.length; start += 32) {
      const batch = await redis.mGet(keys.slice(start, start + 32));
      values.push(...batch.map(value => value ?? undefined));
    }
    return values;
  },
  set: async (key, value) => {
    await redis.set(key, value);
  },
  del: async (key) => {
    await redis.del(key);
  },
  // Callers must re-read after this: the NX reply is not relied on for correctness.
  setIfAbsent: async (key, value) => {
    const result = await redis.set(key, value, { nx: true });
    return result === 'OK';
  },
  incrBy: (key, delta) => redis.incrBy(key, delta),
  compareAndSet: async (expected, writes, deletes = []) => {
    const keys = Object.keys(expected);
    const tx = await redis.watch(...keys);
    let complete = false;
    try {
      await tx.multi();
      const values = await redis.mGet(keys);
      if (keys.some((key, index) => (values[index] ?? undefined) !== expected[key])) return false;
      const receipt = Object.keys(writes).sort((a, b) => writes[a].length - writes[b].length)[0];
      if (receipt) await tx.mSet(writes);
      if (deletes.length) await tx.del(...deletes);
      // MSET's response encoding depends on the Redis bridge. A read queued in
      // the same EXEC returns the stored string on success and nothing on abort.
      if (receipt) await tx.get(receipt);
      let result: unknown[];
      try {
        result = await tx.exec();
      } catch (error) {
        // Devvit Redis reports a watched key that changed by throwing ("redis: transaction failed"),
        // not by returning nothing as plain Redis does. That is an ordinary lost race: nothing was written.
        complete = true;
        if (/transaction failed/i.test(error instanceof Error ? error.message : String(error))) return false;
        throw error;
      }
      complete = true;
      if (!Array.isArray(result)) return false;
      return receipt ? result.at(-1) === writes[receipt] : typeof result.at(-1) === 'number';
    } finally {
      if (!complete) await tx.discard().catch(() => undefined);
    }
  },
});
