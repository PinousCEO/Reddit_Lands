import { BENCHMARKS, type Benchmarks } from '../../shared/economy/benchmarks';
import type { KeyValueStore } from '../ports/kv';

export const BENCHMARK_KEY = `economy:benchmarks:v${BENCHMARKS.version}`;
const editions = new WeakMap<KeyValueStore, Promise<Benchmarks>>();

/** Each edition is immutable, keeping a Studio quote consistent with the
 * server charge. Publish a new version when changing a tariff. */
export const loadBenchmarks = (kv: KeyValueStore): Promise<Benchmarks> => {
  const existing = editions.get(kv);
  if (existing) return existing;
  const loading = (async () => {
    const seed = JSON.stringify(BENCHMARKS);
    await kv.setIfAbsent(BENCHMARK_KEY, seed);
    const stored = await kv.get(BENCHMARK_KEY);
    if (stored !== seed) {
      // Says where the two editions part, so a mismatch seen only on Reddit can be read from the app logs.
      const text = typeof stored === 'string' ? stored : '';
      let at = 0;
      while (at < seed.length && at < text.length && seed[at] === text[at]) at++;
      console.error('benchmark edition mismatch', JSON.stringify({ key: BENCHMARK_KEY, storedType: typeof stored, storedLength: text.length, seedLength: seed.length, at, stored: text.slice(Math.max(0, at - 60), at + 60), seed: seed.slice(Math.max(0, at - 60), at + 60) }));
      throw new Error('Unexpected economy benchmark edition');
    }
    return JSON.parse(stored) as Benchmarks;
  })().catch((error: unknown) => {
    editions.delete(kv);
    throw error;
  });
  editions.set(kv, loading);
  return loading;
};
