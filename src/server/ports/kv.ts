/**
 * Storage port. Game services depend on this, never on Devvit directly, so the
 * same code runs on Devvit Redis, in the standalone dev server and in tests.
 * Only operations that Devvit Redis supports are exposed (no sets / lists /
 * key scans — see REDDIT_CONSTRAINTS.md).
 */
export type KeyValueStore = {
  get: (key: string) => Promise<string | undefined>;
  /** Reads in key order, retaining missing entries. */
  getMany: (keys: string[]) => Promise<(string | undefined)[]>;
  set: (key: string, value: string) => Promise<void>;
  del: (key: string) => Promise<void>;
  /** Sets only if the key does not exist. Returns true when it was written. */
  setIfAbsent: (key: string, value: string) => Promise<boolean>;
  /** Apply all writes only if the watched values still match, including absent keys. */
  compareAndSet: (expected: Record<string, string | undefined>, writes: Record<string, string>, deletes?: string[]) => Promise<boolean>;
  incrBy: (key: string, delta: number) => Promise<number>;
};

export type RequestContext = {
  postId: string | null;
  userId: string | null;
  username: string | null;
  subredditName: string | null;
  /** Set by the platform adapter when this caller may play as test players. Passed on to the client as is. */
  testPlayers?: { slots: readonly number[]; active: number | null };
  /** Granted by the platform adapter for the designated private test installation or local development. */
  playtestFunds?: boolean;
};
