import type { KeyValueStore } from '../ports/kv';

/**
 * Mutual exclusion on top of the storage port, so that a read-modify-write
 * (a wallet balance, an island and the Coins paid for it) is never interleaved
 * with another request's. Built on `setIfAbsent`, the one atomic primitive
 * every backend has (Devvit Redis, the memory store), instead of
 * backend-specific transactions.
 *
 * A lock that was never released (the request died) is taken over after
 * STALE_MS. Locks are always taken in the same order: island first, then
 * wallet; never the other way round.
 */

const STALE_MS = 45_000; // Longer than a Devvit request's 30-second lifetime.
const WAIT_MS = 6000;
const STEP_MS = 15;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export class LockTimeout extends Error {}

export const withLock = async <T>(kv: KeyValueStore, name: string, run: () => Promise<T>): Promise<T> => {
  const key = `lock:${name}`;
  const started = Date.now();
  let token = '';
  for (;;) {
    token = `${Date.now()}:${Math.random().toString(36).slice(2)}`;
    if (await kv.setIfAbsent(key, token)) break;
    const held = await kv.get(key);
    const since = Number((held ?? '').split(':')[0]);
    if (held !== undefined && Number.isFinite(since) && Date.now() - since > STALE_MS) {
      // Whoever held it is gone. Remove it and try again (only one of the waiters wins the next round).
      await kv.compareAndSet({ [key]: held }, {}, [key]);
      continue;
    }
    if (Date.now() - started > WAIT_MS) throw new LockTimeout(`could not lock ${name}`);
    await sleep(STEP_MS);
  }
  try {
    return await run();
  } finally {
    // Only release our own lock: if it went stale and somebody took it over, it is theirs now.
    await kv.compareAndSet({ [key]: token }, {}, [key]);
  }
};

export const walletLock = (userId: string): string => `wallet:${userId}`;
export const islandLock = (postId: string): string => `island:${postId}`;
