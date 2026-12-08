import { describe, it, expect } from 'vitest';
import { createMemoryKv } from './adapters/memoryKv';
import { harborGamesRoutes } from './routes/harborGames';
import { firstTee, golfLevel, golfPoints, nextGolfPrize, verifiedGolfPoints } from '../shared/world/harborGolf';
import { getOrCreateWallet } from './services/walletService';
import { createIsland, islandKey } from './services/islandService';

describe('harbor activities', () => {
  const first = golfLevel(1);
  const angle = Math.atan2(first.cup.x - first.tee.x, first.tee.z - first.cup.z);
  const distance = Math.hypot(first.cup.x - first.tee.x, first.cup.z - first.tee.z);
  const ace = { angle, power: Math.sqrt(7.6 * distance) / 8.8 + .005 };
  it('scores a sunk ball, awards accuracy, and rejects unfinished or extended transcripts', () => {
    expect(verifiedGolfPoints(1, [ace])).toBe(100);
    for (const shots of [[], [ace, ace], [{angle:0,power:0.05}], [{angle:0,power:0}], [null], Array(12).fill({angle:0,power:.04})])
      expect(verifiedGolfPoints(1, shots)).toBeNull();
    expect([1, 2, 3, 4, 9].map(strokes => golfPoints(3, strokes))).toEqual([100,80,60,40,25]);
    expect([0,100,299,300,599,600,1099,1100].map(n=>nextGolfPrize(n).at)).toEqual([100,300,300,600,600,1100,1100,1600]);
  });
  it('credits a personal prize once, including concurrent clears, replay and travel to another island', async () => {
    const kv = createMemoryKv();
    let player: string | null = 'Birch', post = 'one';
    const app = harborGamesRoutes({kv, getContext: () => ({ postId:post, userId:player, username:player, subredditName:'r' })});
    const send = (level: number, shots: unknown, id=crypto.randomUUID()) => app.request('/golf', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({level,id,shots,points:999,coins:999}),
    });
    expect((await send(2,[ace])).status).toBe(409);
    expect((await send(1,[])).status).toBe(400);
    const wallet = await getOrCreateWallet(kv,player);
    const id = crypto.randomUUID();
    const both = await Promise.all([send(1,[ace],id),send(1,[ace],id)]);
    for (const r of both) expect(await r.json()).toMatchObject({progress:{level:2,points:100},clear:{points:100,prize:{coins:75}}});
    expect(await (await send(1,[ace])).json()).toMatchObject({progress:{level:2,points:100},clear:null});
    expect((await getOrCreateWallet(kv,player)).balance).toBe(wallet.balance+75);
    post = 'two';
    expect(await (await app.request('/golf')).json()).toEqual({level:2,points:100});
    player = 'Cedar';
    expect(await (await app.request('/golf')).json()).toEqual(firstTee);
    player = null;
    expect((await send(1,[ace])).status).toBe(403);
  });
  it.each([
    { start: 245, coins: 150, ball: 'Sea Glass' },
    { start: 550, coins: 300, ball: 'Sun Pearl' },
    { start: 1050, coins: 75, ball: undefined },
  ])('pays a milestone when a clear passes it from $start points', async ({ start, coins, ball }) => {
    const kv = createMemoryKv();
    const player = 'Aster';
    const app = harborGamesRoutes({ kv, getContext: () => ({
      postId: 'harbor', userId: player, username: player, subredditName: 'r',
    }) });
    const balance = (await getOrCreateWallet(kv, player)).balance;
    await kv.set('golf-pass:v1:' + player, JSON.stringify({ level: 1, points: start }));
    const clear = () => app.request('/golf', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: 1, id: crypto.randomUUID(), shots: [ace] }),
    });
    const saved = await (await clear()).json();
    expect(saved.progress).toEqual({ level: 2, points: start + 100 });
    expect(saved.clear.prize.coins).toBe(coins);
    expect(saved.clear.prize.ball).toBe(ball);
    expect((await (await clear()).json()).clear).toBeNull();
    expect((await getOrCreateWallet(kv, player)).balance).toBe(balance + coins);
  });
  it('restricts the shop frame to its current owner and rejects non-camera prints', async () => {
    const kv = createMemoryKv(),
      island = createIsland('town', Date.now());
    const o = island.objects.find((o) => o.assetId === 'builtin:cafe')!;
    o.owner = 'Birch';
    await kv.set(islandKey('town'), JSON.stringify(island));
    let player = 'Birch';
    const app = harborGamesRoutes({
      kv,
      getContext: () => ({ postId: 'town', userId: player, username: player, subredditName: 'r' }),
    });
    const post = (path: string, body: object) =>
      app.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const cardId = crypto.randomUUID(),
      path = '/shop-postcard/' + o.id;
    expect((await post('/postcards', { id: cardId, image: 'x', subjects: [] })).status).toBe(400);
    expect((await post(path, { cardId })).status).toBe(404);
    await kv.set('postcards:town:Birch:' + cardId, JSON.stringify({ id: cardId }));
    expect((await post(path, { cardId })).status).toBe(200);
    player = 'Cedar';
    expect((await post(path, { cardId: null })).status).toBe(403);
    expect(await (await app.request(path)).json()).toMatchObject({ card: { id: cardId } });
    o.owner = player;
    await kv.set(islandKey('town'), JSON.stringify(island));
    expect(await (await app.request(path)).json()).toEqual({ card: null });
  });
});
