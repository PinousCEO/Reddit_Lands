import type { KeyValueStore } from '../ports/kv';

/** In-memory store for the standalone dev server and unit tests. */
export const createMemoryKv = (data = new Map<string, string>()): KeyValueStore & { dump: () => Record<string, string> } => {
  return {
    get: async (key) => data.get(key),
    getMany: async (keys) => keys.map(key => data.get(key)),
    set: async (key, value) => {
      data.set(key, value);
    },
    del: async (key) => {
      data.delete(key);
    },
    setIfAbsent: async (key, value) => {
      if (data.has(key)) return false;
      data.set(key, value);
      return true;
    },
    incrBy: async (key, delta) => {
      const next = Number(data.get(key) ?? '0') + delta;
      data.set(key, String(next));
      return next;
    },
    compareAndSet: async (expected, writes, deletes = []) => {
      if (Object.entries(expected).some(([key, value]) => data.get(key) !== value)) return false;
      for (const [key, value] of Object.entries(writes)) data.set(key, value);
      for (const key of deletes) data.delete(key);
      return true;
    },
    dump: () => Object.fromEntries(data),
  };
};
