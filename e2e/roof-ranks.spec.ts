import { expect, test } from '@playwright/test';
import type { EconomyResponse } from '../src/shared/api/contracts';
import { SLICE_MS } from '../src/shared/economy/sim';
import { createMemoryKv } from '../src/server/adapters/memoryKv';
import { createApi } from '../src/server/app';
import { createIsland, storeIsland } from '../src/server/services/islandService';
import { openGame, waitFrames } from './helpers';

test('roof medals follow the ledger’s three leading operators as shops open', async ({ page }) => {
  const kv = createMemoryKv();
  let now = 4_000 * SLICE_MS;
  const island = createIsland('roof-medals', now);
  const names = ['juniper', 'rowan', 'fern', 'reed'];
  const shops = ['cafe', 'bakery', 'townhouse', 'cottage'].map((type, i) => {
    const site = island.objects.find(o => o.assetId === 'builtin:' + type)!;
    site.assetId = i % 2 ? 'builtin:bakery' : 'builtin:cafe';
    return site;
  });
  // A café or bakery with an owner opens by itself, so the others get their owners later on.
  const own = (i: number) => { shops[i]!.ownerName = names[i]!; shops[i]!.owner = 't2_' + names[i]; };
  own(0);
  await storeIsland(kv, island);
  const api = createApi({ kv, now: () => now, getContext: req => {
    const name = req.headers.get('operator') ?? 'visitor';
    return { postId: island.id, userId: 't2_' + name, username: name, subredditName: 'dev' };
  } });
  const openShop = async (shop: typeof shops[number]) => {
    const res = await api.request('/business/validate', { method: 'POST',
      headers: { operator: shop.ownerName!, 'content-type': 'application/json' },
      body: JSON.stringify({ objectId: shop.id, description: 'Coffee and cake' }) });
    expect(res.ok, await res.text()).toBe(true);
  };
  await openShop(shops[0]!);
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const req = route.request(), url = new URL(req.url());
    const res = await api.request(url.pathname.slice(4) + url.search, {
      method: req.method(), headers: req.headers(), body: req.postData() ?? undefined,
    });
    await route.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() });
  });
  await page.setViewportSize({ width: 390, height: 740 });
  const errors = await openGame(page, 'adaptive=0&quality=medium');
  const medals = page.getByRole('img', { name: /Owner ranked #/ });
  await expect(medals).toHaveCount(1);

  for (const i of [1, 2, 3]) own(i);
  await storeIsland(kv, island);
  for (const shop of shops.slice(1)) await openShop(shop);
  now += 120 * SLICE_MS;
  await page.evaluate(() => (window as unknown as {
    __game: { getState(): { pollEconomy(): Promise<void> } };
  }).__game.getState().pollEconomy());
  const { economy }: EconomyResponse = await (await api.request('/economy')).json();
  expect(economy.ranking).toHaveLength(4);
  await expect(medals).toHaveCount(3);
  await page.getByTestId('tool-ledger').click();
  for (const [i, row] of economy.ranking.entries()) {
    await expect(page.getByTestId('rank-' + (i + 1))).toContainText('u/' + row.name);
    const tag = page.locator(`.place-tag[data-id="${shops.find(shop => shop.owner === row.userId)!.id}"]`);
    if (i < 3) await expect(tag.getByRole('img', { name: `Owner ranked #${i + 1} by net income today` })).toHaveText('#' + (i + 1));
    else await expect(tag.locator('.place-tag__rank')).toHaveCount(0);
  }
  await page.getByTestId('ledger-close').click();
  for (const [width, suffix] of [[390, 'phone'], [1150, 'desktop']] as const) {
    await page.setViewportSize({ width, height: 740 });
    await waitFrames(page, 40);
    await expect(medals).toHaveCount(3);
    const painted = page.locator('.place-tag[data-rank]:not([data-medal-only]) .place-tag__details .place-tag__rank, .place-tag[data-medal-only] .place-tag__medal .place-tag__rank');
    await expect(painted).toHaveCount(3);
    for (const medal of await painted.all()) {
      await expect(medal).toBeVisible();
      await expect(medal).toBeInViewport();
    }
    await page.screenshot({ path: `e2e/shots/roof-owner-ranks-${suffix}.png` });
  }
  expect(errors).toEqual([]);
});
