import { describe, expect, it } from 'vitest';
import type { GoldDTO, InitResponse } from '../shared/api/contracts';
import { islandChannel } from '../shared/api/realtime';
import { GOLD_PACKS, goldPack } from '../shared/economy/goldPacks';
import { createMemoryKv } from './adapters/memoryKv';
import { lazyGenerator } from './adapters/openAiInterpreter';
import { createMockGenerator, createStoredGold } from './adapters/providers';
import { createApi } from './app';
import { checkPlay } from './services/playCheck';
import { checkStorage } from './services/storageCheck';
import { createStudioJobs } from './services/studioJobs';
import { startStudioCheck, reportStudioCheck } from './services/studioReleaseCheck';
import { loadIsland } from './services/islandService';

it('saves the private delivery check on its isolated island through the land and save APIs', async () => {
  const kv = createMemoryKv();
  const dispatch: string[] = [];
  const payment = createStoredGold(kv, { name: 'check', sandbox: true });
  const jobs = createStudioJobs({ kv, generator: createMockGenerator(), payment, now: Date.now, schedule: async key => { dispatch.push(key); } });
  const receipt = 'qa_liner_20261130_a';
  await startStudioCheck(jobs, receipt);
  for (const key of dispatch) await jobs.run(key);
  await reportStudioCheck(jobs, kv, receipt);
  const island = await loadIsland(kv, 'selftest_' + receipt);
  expect(island?.objects.some(o => o.id === 'qa-object' && o.owner === 'qa_studio_delivery')).toBe(true);
});

/** What the Reddit entry point adds on top of the platform-independent API. */

describe('storage check', () => {
  it('passes on a store that keeps its promises and leaves nothing behind', async () => {
    const kv = createMemoryKv();
    await kv.set('island:t3_x', 'kept');
    const report = await checkStorage(kv, 'unit');
    expect(report.checks.filter((c) => !c.ok)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.checks.length).toBeGreaterThanOrEqual(10);
    expect(kv.dump()).toEqual({ 'island:t3_x': 'kept' });
  });

  it('reports a store whose compare-and-set does not compare', async () => {
    const kv = createMemoryKv();
    const broken = { ...kv, compareAndSet: async (_expected: Record<string, string | undefined>, writes: Record<string, string>, deletes: string[] = []) => {
      for (const [key, value] of Object.entries(writes)) await kv.set(key, value);
      for (const key of deletes) await kv.del(key);
      return true;
    } };
    const report = await checkStorage(broken, 'unit');
    expect(report.ok).toBe(false);
    expect(report.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(expect.arrayContaining([
      'compareAndSet refuses and changes nothing when one value differs',
      'of several compareAndSet calls racing from the same value exactly one wins',
    ]));
  });
});

describe('play check', () => {
  it('plays a two-player session through the real API, twice in a row, without touching other islands', async () => {
    const kv = createMemoryKv();
    await kv.set('island:t3_real:state', 'kept');
    await kv.set('wallet:t2_real', '{"balance":123}');
    await kv.set('market:index', '["real-listing"]');
    for (let run = 0; run < 2; run++) {
      const report = await checkPlay(kv);
      expect(report.steps.filter((s) => !s.ok)).toEqual([]);
      expect(report.steps).toHaveLength(11);
    }
    const left = kv.dump();
    expect(left['island:t3_real:state']).toBe('kept');
    expect(left['wallet:t2_real']).toBe('{"balance":123}');
    expect(left['market:index']).toBe('["real-listing"]');
    expect(Object.keys(left).filter(key => key.startsWith('listing:') || key.startsWith('listingFor:'))).toEqual(['listing:seq']);
    expect(left['studio:jobs:pending']).toBeUndefined();
  });

  it('stops at the first step that fails and says which', async () => {
    const kv = createMemoryKv();
    const broken = { ...kv, compareAndSet: async () => false };
    const report = await checkPlay(broken);
    expect(report.ok).toBe(false);
    expect(report.steps.at(-1)?.ok).toBe(false);
    expect(report.steps.filter((s) => !s.ok)).toHaveLength(1);
  });
});

describe('Gold bought with Reddit Gold', () => {
  const setup = () => {
    const kv = createMemoryKv();
    const gold = createStoredGold(kv, { name: 'reddit-gold', sandbox: false, packs: GOLD_PACKS });
    return { kv, gold };
  };

  it('every pack is priced at a tier Reddit accepts and delivers more Gold the more it costs', () => {
    const tiers = [5, 25, 50, 100, 150, 200, 250, 300, 350, 400, 450, 500];
    for (const pack of GOLD_PACKS) expect(tiers).toContain(pack.price);
    const sorted = [...GOLD_PACKS].sort((a, b) => a.price - b.price);
    for (let i = 1; i < sorted.length; i++) expect(sorted[i].gold / sorted[i].price).toBeGreaterThanOrEqual(sorted[i - 1].gold / sorted[i - 1].price);
    expect(goldPack('studio_gold_50')?.gold).toBe(50);
    expect(goldPack('nope')).toBeUndefined();
  });

  it('delivers an order once however often Reddit asks, also when the requests arrive together', async () => {
    const { gold } = setup();
    expect(await gold.balance('t2_a')).toBe(100);
    const results = await Promise.all(Array.from({ length: 5 }, () => gold.credit('t2_a', 'order-1', 150)));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && !r.already)).toHaveLength(1);
    expect(await gold.balance('t2_a')).toBe(250);
    expect(await gold.credit('t2_a', 'order-1', 150)).toEqual({ ok: true, balance: 250, already: true });
    expect(await gold.credit('t2_a', 'order-2', 50)).toEqual({ ok: true, balance: 300, already: false });
    expect((await gold.credit('t2_a', 'order-3', 0)).ok).toBe(false);
    expect(await gold.balance('t2_b')).toBe(100);
  });

  it('a refund takes the Gold back once, never below zero, and only for a delivered order', async () => {
    const { gold } = setup();
    await gold.credit('t2_a', 'order-1', 150);
    expect(await gold.charge('t2_a', 200)).toBe(50);
    expect(await gold.revoke('order-1')).toEqual({ ok: true, balance: 0, already: false });
    expect(await gold.revoke('order-1')).toEqual({ ok: true, balance: 0, already: true });
    expect((await gold.revoke('never')).ok).toBe(false);
    // A refunded order is not delivered again.
    expect(await gold.credit('t2_a', 'order-1', 150)).toEqual({ ok: true, balance: 0, already: true });
  });

  it('the API offers packs only where purchases are connected', async () => {
    const { kv, gold } = setup();
    const ctx = () => ({ postId: 't3_island', userId: 't2_a', username: 'a', subredditName: 'sub' });
    const reddit = createApi({ kv, payment: gold, getContext: ctx });
    const init = (await (await reddit.request('/init')).json()) as InitResponse;
    expect(init.gold).toMatchObject({ balance: 100, sandbox: false, packs: GOLD_PACKS });
    await gold.credit('t2_a', 'order-1', 50);
    expect((await (await reddit.request('/gold')).json()) as GoldDTO).toMatchObject({ balance: 150, packs: GOLD_PACKS });

    const standalone = createApi({ kv: createMemoryKv(), getContext: ctx });
    const plain = (await (await standalone.request('/init')).json()) as InitResponse;
    expect(plain.gold?.sandbox).toBe(true);
    expect(plain.gold?.packs).toBeUndefined();
    const loggedOut = createApi({ kv: createMemoryKv(), getContext: () => ({ ...ctx(), userId: null }) });
    expect((await loggedOut.request('/gold')).status).toBe(401);
  });
});

describe('AI key looked up while serving', () => {
  it('uses the mock until a key appears, then the real generator, without a restart', async () => {
    const mock = createMockGenerator();
    let configured = false;
    const real = { name: 'openai:test', isMock: false, generate: async () => ({ real: true }), classify: async () => ({ category: 'decor', community: 'none' }) };
    const lazy = lazyGenerator(async () => (configured ? real : null), mock);
    expect(lazy.isMock).toBe(true);
    await lazy.generate('a tree', 'nature');
    expect(lazy.isMock).toBe(true);
    configured = true;
    // The lookup is not repeated on every call; it is retried after a short while.
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 31_000;
      expect(await lazy.generate('a tree', 'nature')).toEqual({ real: true });
    } finally {
      Date.now = realNow;
    }
    expect(lazy.isMock).toBe(false);
    expect(lazy.name).toBe('openai:test');
    expect(await lazy.classify?.('a gate')).toEqual({ category: 'decor', community: 'none' });
  });
});

describe('island realtime channel', () => {
  it('is one channel per post, made only of characters the platform accepts', () => {
    expect(islandChannel('t3_1abc9z')).toBe('island_t3_1abc9z');
    expect(islandChannel('dev-island:1')).toMatch(/^[a-zA-Z0-9_]+$/);
    expect(islandChannel('t3_a')).not.toBe(islandChannel('t3_b'));
  });
});
