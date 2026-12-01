import { describe, expect, it } from 'vitest';
import type { ApiError, InitResponse } from '../shared/api/contracts';
import { decodeGrid } from '../shared/world/terrain';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';
import type { RequestContext } from './ports/kv';
import { ISLAND_COUNT_KEY, getOrCreateIsland, islandKey } from './services/islandService';

const ctx = (postId: string | null): RequestContext => ({ postId, userId: 't2_u', username: 'u', subredditName: 'sub' });

describe('island service', () => {
  it('creates an island once and returns the stored copy afterwards', async () => {
    const kv = createMemoryKv();
    const first = await getOrCreateIsland(kv, 't3_one', 1000);
    const again = await getOrCreateIsland(kv, 't3_one', 2000);
    expect(again).toEqual(first);
    expect(again.createdAt).toBe(1000);
    expect(await kv.get(ISLAND_COUNT_KEY)).toBe('1');
    expect(() => decodeGrid(first.grid)).not.toThrow();
  });

  it('gives every post its own island', async () => {
    const kv = createMemoryKv();
    const a = await getOrCreateIsland(kv, 't3_a', 1);
    const b = await getOrCreateIsland(kv, 't3_b', 1);
    expect(a.id).not.toBe(b.id);
    expect(a.seed).not.toBe(b.seed);
    expect(a.grid.t).not.toBe(b.grid.t);
    expect(await kv.get(ISLAND_COUNT_KEY)).toBe('2');
  });

  it('survives concurrent first visits without double counting', async () => {
    const kv = createMemoryKv();
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => getOrCreateIsland(kv, 't3_race', i)));
    for (const r of results) expect(r).toEqual(results[0]);
    expect(await kv.get(ISLAND_COUNT_KEY)).toBe('1');
  });

  it('recovers from corrupt stored data', async () => {
    const kv = createMemoryKv();
    await kv.set(islandKey('t3_bad'), '{"id":"t3_bad","seed":1,"grid":{"w":2,"h":2,"t":"9"},"objects":[]}');
    const island = await getOrCreateIsland(kv, 't3_bad', 5);
    expect(() => decodeGrid(island.grid)).not.toThrow();
    await kv.set(islandKey('t3_bad2'), 'not json');
    const island2 = await getOrCreateIsland(kv, 't3_bad2', 5);
    expect(island2.id).toBe('t3_bad2');
  });
});

describe('GET /init', () => {
  it('returns the island for the post in context', async () => {
    const api = createApi({ kv: createMemoryKv(), getContext: () => ctx('t3_post'), now: () => 777 });
    const res = await api.request('/init');
    expect(res.status).toBe(200);
    const body = (await res.json()) as InitResponse;
    expect(body.island.id).toBe('t3_post');
    expect(body.viewer.username).toBe('u');
    expect(body.serverTime).toBe(777);
    expect(body.island.grid.t.length).toBe(body.island.grid.w * body.island.grid.h);
  });

  it('takes identity from the platform context, never from the request', async () => {
    const api = createApi({ kv: createMemoryKv(), getContext: () => ctx('t3_real') });
    const res = await api.request('/init?postId=t3_forged', { headers: { 'x-post-id': 't3_forged' } });
    const body = (await res.json()) as InitResponse;
    expect(body.island.id).toBe('t3_real');
  });

  it('rejects calls without a post', async () => {
    const api = createApi({ kv: createMemoryKv(), getContext: () => ctx(null) });
    const res = await api.request('/init');
    expect(res.status).toBe(400);
    expect(((await res.json()) as ApiError).code).toBe('no_post');
  });

  it('does not leak internals when storage fails', async () => {
    const kv = createMemoryKv();
    kv.get = async () => {
      throw new Error('redis down: secret-connection-string');
    };
    const api = createApi({ kv, getContext: () => ctx('t3_x') });
    const res = await api.request('/init');
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('secret');
  });
});
