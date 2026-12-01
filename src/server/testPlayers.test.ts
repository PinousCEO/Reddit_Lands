import { describe, expect, it } from 'vitest';
import type { InitResponse } from '../shared/api/contracts';
import { TEST_PLAYER_SLOTS, requestedTestSlot, testIdentity } from '../shared/api/testPlayers';
import { createMemoryKv } from './adapters/memoryKv';
import { createStoredGold } from './adapters/providers';
import { createApi } from './app';
import type { RequestContext } from './ports/kv';
import { PLAYTEST_FUNDS, studioGoldKey, walletKey } from './services/walletService';

describe('test players', () => {
  it('accepts only the slots that exist', () => {
    expect(requestedTestSlot('2')).toBe(2);
    expect(requestedTestSlot('3')).toBe(3);
    for (const bad of [null, undefined, '', '0', '1', '4', '2.5', 'abc', '-2', 't2_someone']) expect(requestedTestSlot(bad)).toBeNull();
  });

  it('gives each slot its own identity that cannot collide with a real account or another tester', () => {
    const real = { userId: 't2_abc12', username: 'Harbor' };
    const ids = TEST_PLAYER_SLOTS.map((slot) => testIdentity(real, slot));
    expect(new Set([real.userId, ...ids.map((i) => i.userId)]).size).toBe(TEST_PLAYER_SLOTS.length + 1);
    // Real Reddit ids are "t2_" plus base 36: the hyphen keeps test ids out of that space.
    for (const id of ids) expect(id.userId).not.toMatch(/^t2_[a-z0-9]+$/);
    expect(testIdentity({ userId: 't2_zzz', username: 'Elm' }, 2).userId).not.toBe(ids[0].userId);
    expect(ids[0].username).toBe('Harbor_player2');
  });

  it('a tester in two tabs is two separate players on the same island, and only the adapter can grant it', async () => {
    const kv = createMemoryKv();
    const real = { userId: 't2_mod', username: 'mod' };
    // Stands in for the Reddit adapter: this caller has already been judged a moderator of a test community.
    const api = createApi({ kv, getContext: (req): RequestContext => {
      const slot = requestedTestSlot(req.headers.get('x-test-player'));
      const who = slot === null ? real : testIdentity(real, slot);
      return { postId: 't3_island', ...who, subredditName: 'sub', testPlayers: { slots: TEST_PLAYER_SLOTS, active: slot } };
    } });
    const init = async (slot?: number) => (await (await api.request('/init', { headers: slot ? { 'x-test-player': String(slot) } : {} })).json()) as InitResponse;
    const [me, two] = [await init(), await init(2)];
    expect(me.viewer).toEqual({ ...real, testPlayers: { slots: TEST_PLAYER_SLOTS, active: null } });
    expect(two.viewer.userId).toBe('t2_test2-mod');
    expect(two.viewer.testPlayers?.active).toBe(2);
    expect(two.island.id).toBe(me.island.id);
    expect(two.wallet).toEqual(me.wallet);
    expect(Object.keys(kv.dump()).filter((k) => k.startsWith('wallet:')).sort()).toEqual(['wallet:t2_mod', 'wallet:t2_test2-mod']);

    // An ordinary deployment never offers it, whatever the client sends.
    const plain = createApi({ kv: createMemoryKv(), getContext: () => ({ postId: 't3_island', ...real, subredditName: 'sub' }) });
    const viewer = ((await (await plain.request('/init', { headers: { 'x-test-player': '2' } })).json()) as InitResponse).viewer;
    expect(viewer).toEqual(real);
  });

  it('credits an existing tester once on entry across tabs and islands, alongside real purchases', async () => {
    const kv = createMemoryKv(), user = 't2_mod';
    const gold = createStoredGold(kv, { name: 'test-payments', sandbox: false });
    const api = createApi({ kv, payment: gold, getContext: req => ({
      userId: user, username: 'mod', postId: req.headers.get('post') ?? 'island', subredditName: 'dev', playtestFunds: true,
    }) });
    const init = async (path = '/init', post = 'island'): Promise<InitResponse> => {
      const response = await api.request(path, { headers: { post } });
      expect(response.status).toBe(200);
      return response.json();
    };
    await kv.set(walletKey(user), JSON.stringify({ balance: 1300 }));
    await kv.set(studioGoldKey(user), '37');
    const preview = await init('/init?preview=1');
    expect(preview.wallet?.balance).toBe(1300);
    expect(preview.gold?.balance).toBe(37);
    const [purchase] = await Promise.all([gold.credit(user, 'real-order', 150), init(), init('/init', 'other-island')]);
    expect(purchase.ok).toBe(true);
    const funded = await init();
    expect(funded.wallet?.balance).toBe(1300 + PLAYTEST_FUNDS.coins);
    expect(funded.gold?.balance).toBe(37 + 150 + PLAYTEST_FUNDS.gold);
    await gold.charge(user, 50, 'design');
    expect((await init()).gold?.balance).toBe(funded.gold!.balance - 50);
  });

  it('ordinary players cannot request a stipend through client headers', async () => {
    const kv = createMemoryKv();
    const api = createApi({ kv, getContext: () => ({ userId: 't2_a', username: 'a', postId: 'post', subredditName: 'lands_game_dev' }) });
    const init: InitResponse = await (await api.request('/init', { headers: { 'x-test-player': '2', 'x-test-funds': '1' } })).json();
    expect(init.wallet?.balance).toBe(5000);
    expect(init.gold?.balance).toBe(100);
  });
});
