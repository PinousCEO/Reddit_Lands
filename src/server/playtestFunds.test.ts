import { describe, expect, it } from 'vitest';
import type { InitResponse } from '../shared/api/contracts';
import { createMemoryKv } from './adapters/memoryKv';
import { createStoredGold } from './adapters/providers';
import { createApi } from './app';
import { PLAYTEST_FUNDS, studioGoldKey, walletKey } from './services/walletService';

describe('playtest stipend', () => {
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
    const init: InitResponse = await (await api.request('/init', { headers: { 'x-test-funds': '1' } })).json();
    expect(init.wallet?.balance).toBe(5000);
    expect(init.gold?.balance).toBe(100);
  });
});
