import { expect, test, type Page } from '@playwright/test';
import { createApi } from '../src/server/app';
import { createMemoryKv } from '../src/server/adapters/memoryKv';
import { createMockGenerator } from '../src/server/adapters/providers';
import { createIsland, storeIsland } from '../src/server/services/islandService';
import type { InitResponse, StudioJobDTO } from '../src/shared/api/contracts';
import { getBuiltinAsset } from '../src/shared/assets/catalog';
import { BENCHMARKS } from '../src/shared/economy/benchmarks';
import { rectOf } from '../src/shared/world/editor';
import { decodeGrid, encodeGrid, setTile, Terrain } from '../src/shared/world/terrain';
import { finishedDesign, openGame, placeOwnedDesign } from './helpers';

async function useTestApi(page: Page, api: ReturnType<typeof createApi>) {
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const req = route.request(), url = new URL(req.url());
    const res = await api.request(url.pathname.slice(4) + url.search, {
      method: req.method(), headers: req.headers(), body: req.postData() ?? undefined,
    });
    await route.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() });
  });
}

/** A workshop order (the mat's size, the daily free design, no lot) whose model the review keeps rejecting until approved. */
async function failedWorkshopOrder(page: Page) {
  const kv = createMemoryKv();
  const viewer = { userId: 't2_artist', username: 'artist' };
  const prompt = 'A small fountain with a bronze fish';
  const notes = 'Add a recognizable bronze fish above the stone basin. Give it a distinct tail and curved fins so its silhouette is clear from the side as well as from the front. Bring the water spout up to the mouth and lower the rim so it does not hide the fish.';
  const review = { approved: false };
  const api = createApi({ kv, generator: { ...createMockGenerator(), isMock: false, review: async () => review.approved
    ? { matches: true } : { matches: false, category: 'decor', correction: notes } },
    getContext: () => ({ ...viewer, postId: 'studio-retry', subredditName: 'dev' }) });
  const latest = async (): Promise<StudioJobDTO> => (await (await api.request('/assets/jobs')).json()).job;
  const response = await api.request('/assets/jobs', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requestId: 'returning-design', prompt, daily: true, footprint: [2, 2] }) });
  expect(response.status).toBe(202);
  await expect.poll(async () => (await latest()).status).toBe('failed');
  await useTestApi(page, api);
  await page.setViewportSize({ width: 390, height: 740 });
  await openGame(page, 'quality=low');
  return { prompt, notes, review, latest };
}

/** Puts the failed piece away from the workshop the corner notice opens. */
async function putAway(page: Page) {
  await page.getByTestId('studio-chip').getByRole('button').first().click();
  await page.getByTestId('workshop-failed').getByRole('button', { name: 'Put away' }).click();
  await page.getByTestId('workshop-close').click();
}

test('a failed workshop design can be put away, then retried from My designs after returning to the game', async ({ page }) => {
  const { prompt, notes, review, latest } = await failedWorkshopOrder(page);
  // The corner notice says it was not made, and opens the workshop to say why.
  const chip = page.getByTestId('studio-chip');
  await expect(chip).toHaveAttribute('data-stage', 'failed');
  await expect(chip).toContainText(prompt);
  await expect(chip).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: 'e2e/shots/studio-retry-phone.png' });
  await chip.getByRole('button').first().click();
  const failed = page.getByTestId('workshop-failed');
  await expect(failed).toContainText(notes);
  await expect(failed.getByRole('button', { name: 'Try again' })).toBeVisible();
  await failed.getByRole('button', { name: 'Put away' }).click();
  await expect(failed).toHaveCount(0);
  await page.getByTestId('workshop-close').click();
  await expect(chip).toHaveCount(0);
  // Put away stays put away after a reload, but the design is not lost: My designs still offers a retry.
  await page.reload();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __game?: { getState(): { studioJob: { id: string } | null } } })
    .__game?.getState().studioJob?.id ?? null), { timeout: 30_000 }).toBe('returning-design');
  await expect(chip).toHaveCount(0);
  await page.getByTestId('tool-market').click();
  await page.getByTestId('market-tab-mine').click();
  const retry = page.getByRole('button', { name: 'Retry design' });
  await expect(retry).toBeVisible();
  review.approved = true;
  await retry.click();
  await expect(page.getByTestId('studio-delivery-inspect')).toBeVisible();
  await expect(page.getByTestId('market-tab-mine')).toHaveAttribute('aria-selected', 'true');
  const recovered = await latest();
  expect(recovered).toMatchObject({ id: 'returning-design', prompt, status: 'ready', result: { charged: 0, gold: { balance: 100 } } });
  expect(recovered.site).toBeUndefined();
  expect(recovered.result!.asset.footprint).toEqual([2, 2]);
  expect(recovered.result!.gold.freeDesignAt).toBeGreaterThan(Date.now());
  await expect(page.getByTestId('mine-' + recovered.result!.asset.id)).toBeVisible();
});

// App bug: "Put away" adds the job id to the workshop's taken list, and a retry keeps that id, so the finished retry is never announced.
test('a design retried after being put away is announced in the corner when it is ready, and can be placed from there', async ({ page }) => {
  const { review, latest } = await failedWorkshopOrder(page);
  await putAway(page);
  await page.getByTestId('tool-market').click();
  await page.getByTestId('market-tab-mine').click();
  review.approved = true;
  await page.getByRole('button', { name: 'Retry design' }).click();
  await expect.poll(async () => (await latest()).status).toBe('ready');
  await expect(page.getByTestId('studio-delivery-inspect')).toBeVisible();
  await page.getByTestId('market-close').click();
  const chip = page.getByTestId('studio-chip');
  await expect(chip).toHaveAttribute('data-stage', 'ready');
  await page.getByTestId('studio-chip-place').click();
  await expect(page.getByTestId('editor')).toBeVisible();
  const asset = (await latest()).result!.asset;
  await expect(page.getByTestId('asset-' + asset.id)).toHaveAttribute('aria-pressed', 'true');
});

test('a returning creator with zero Gold can recover a misclassified ornament from My designs', async ({ page }) => {
  const kv = createMemoryKv();
  const original = { ...getBuiltinAsset('builtin:cafe')!, id: 'gen:legacy', category: 'building',
    creatorId: 't2_builder', creatorName: 'builder', name: 'Original design', prompt: '목재 글라디우스 장신구', benchmarkVersion: BENCHMARKS.version };
  await kv.set('asset:' + original.id, JSON.stringify(original));
  await kv.set('owned:' + original.creatorId, JSON.stringify([original.id]));
  await kv.set('gold:' + original.creatorId, '0');
  const api = createApi({ kv, getContext: () => ({ postId: 'correction', userId: original.creatorId, username: 'builder', subredditName: 'dev' }) });
  await useTestApi(page, api);
  await page.setViewportSize({ width: 390, height: 740 });
  await openGame(page, 'quality=low');
  await page.getByTestId('tool-market').click();
  await page.getByTestId('market-tab-mine').click();
  await page.getByTestId('manage-gen:legacy').click();
  const remake = page.getByRole('button', { name: 'Remake as ornament · Free' });
  await remake.click();
  const corrected = page.getByTestId('mine-gen:1');
  await expect(corrected).toContainText(original.prompt, { timeout: 18_000 });
  await expect(corrected).toContainText('1×1');
  await expect(page.getByTestId('market-gold')).toHaveText('0');
  await expect(page.getByTestId('mine-gen:legacy')).toBeVisible();
  await expect(remake).toHaveCount(0);
  await page.reload();
  await page.getByTestId('tool-market').click();
  await page.getByTestId('market-tab-mine').click();
  await expect(corrected).toBeVisible();
  await expect(remake).toHaveCount(0);
});

test('Retry design fits an old lot order\'s written 4×3 café on twelve owned tiles and saves there', async ({ page }) => {
  const kv = createMemoryKv();
  const owner = 't2_cafe';
  const island = createIsland('retry-size', Date.now());
  const plot = { x0: 25, y0: 25, w: 4, d: 3 };
  const grid = decodeGrid(island.grid);
  for (let y = plot.y0; y < plot.y0 + plot.d; y++)
    for (let x = plot.x0; x < plot.x0 + plot.w; x++) setTile(grid, x, y, Terrain.Grass);
  await storeIsland(kv, { ...island, grid: encodeGrid(grid), objects: [],
    claims: [{ ...plot, owner, ownerName: 'artist', id: 'my-lot' }] });
  const prompt = '4x3 오션뷰 카페';
  const id = 'legacy-cafe-retry';
  const jobKey = 'studio:job:' + owner + ':' + id;
  // Old receipts could capture the width of the drag and ignore the written request.
  await kv.set(jobKey, JSON.stringify({ id, user: { id: owner, name: 'artist' }, createdAt: 1234,
    site: { ...plot, w: 5, islandId: island.id }, order: { prompt, lot: [5, 3], price: 50, daily: false },
    attempt: 0, leaseUntil: 0, status: 'failed', error: { code: 'generation_failed', message: 'Model rejected.' } }));
  await kv.set('studio:latest:' + owner, jobKey);
  const generated: Array<readonly number[] | undefined> = [];
  const api = createApi({ kv, generator: { ...createMockGenerator(), isMock: false,
    generate: async (_prompt, _category, footprint) => {
      generated.push(footprint);
      return { ...getBuiltinAsset('builtin:cafe')!.blueprint, footprint: [5, 3] };
    }, review: async () => ({ matches: true }) },
    getContext: () => ({ postId: island.id, userId: owner, username: 'artist', subredditName: 'dev' }) });
  await useTestApi(page, api);
  await page.setViewportSize({ width: 390, height: 740 });
  await openGame(page, 'quality=low&land=1');
  await page.getByTestId('tool-market').click();
  await page.getByTestId('market-tab-mine').click();
  await page.getByRole('button', { name: 'Retry design' }).click();
  await expect(page.getByTestId('studio-delivery-inspect')).toBeVisible();
  const made = await finishedDesign(page, prompt);
  expect(made.footprint).toEqual([4, 3]);
  // Placed like any of the player's designs: from Objects → Owned, onto the twelve owned tiles.
  await page.getByTestId('market-close').click();
  await placeOwnedDesign(page, made.id, { x: plot.x0, y: plot.y0 });
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('saved')).toBeVisible();
  expect(generated).toEqual([[4, 3]]);
  const saved: InitResponse = await (await api.request('/init')).json();
  expect(saved.owned).toHaveLength(1);
  const asset = saved.assets.find(a => a.id === saved.owned[0])!;
  expect(asset).toMatchObject({ footprint: [4, 3], blueprint: { footprint: [4, 3] } });
  expect(saved.island.objects).toHaveLength(1);
  expect(saved.island.objects[0]).toMatchObject({ assetId: asset.id, owner });
  expect(rectOf(saved.island.objects[0], asset)).toEqual(plot);
  expect(saved.gold?.balance).toBe(50);
});

test('a creator with zero Gold sizes an old café with no recorded dimensions, places it and saves', async ({ page }) => {
  const kv = createMemoryKv();
  const viewer = { username: 'artist', userId: 't2_cafe' };
  const cafe = getBuiltinAsset('builtin:cafe')!;
  const source = { ...cafe, id: 'gen:harbor', creatorId: viewer.userId, creatorName: viewer.username,
    name: 'Harbor Café', prompt: 'Oceanfront café', benchmarkVersion: BENCHMARKS.version,
    footprint: [4, 5], blueprint: { ...cafe.blueprint, footprint: [4, 5] } };
  const island = createIsland('choose-fit', Date.now());
  const rect = { x0: Math.floor(island.grid.w / 2) - 2, y0: Math.floor(island.grid.h / 2) - 1, w: 4, d: 3 };
  const grid = decodeGrid(island.grid);
  for (let y = rect.y0; y < rect.y0 + rect.d; y++)
    for (let x = rect.x0; x < rect.x0 + rect.w; x++) setTile(grid, x, y, Terrain.Grass);
  await storeIsland(kv, { ...island, objects: [], grid: encodeGrid(grid),
    claims: [{ ...rect, owner: viewer.userId, ownerName: viewer.username, id: 'cafe-plot' }] });
  await kv.set('asset:' + source.id, JSON.stringify(source));
  await kv.set('owned:' + viewer.userId, JSON.stringify([source.id]));
  await kv.set('created:' + viewer.userId, JSON.stringify([source.id]));
  await kv.set('gold:' + viewer.userId, '0');
  const api = createApi({ kv, getContext: () => ({ ...viewer, postId: island.id, subredditName: 'dev' }) });
  await useTestApi(page, api);
  await page.setViewportSize({ width: 390, height: 740 });
  await openGame(page, 'quality=low&land=1');
  await page.getByTestId('tool-market').click();
  await page.getByTestId('market-tab-mine').click();
  const card = page.getByTestId('mine-' + source.id);
  await page.getByTestId('manage-' + source.id).click();
  await card.getByRole('button', { name: 'Resize', exact: true }).click();
  await card.getByLabel('Width', { exact: true }).selectOption('4');
  await card.getByLabel('Depth', { exact: true }).selectOption('3');
  const fit = card.getByRole('button', { name: /fit.*place/i });
  await fit.scrollIntoViewIfNeeded();
  await expect(fit).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: 'e2e/shots/market-resize-phone.png' });
  await fit.click();
  await expect(page.getByTestId('editor')).toBeVisible();
  const point = await page.evaluate(rect => {
    const engine = (window as unknown as { __engine: { screenAtTile(x: number, z: number): {x: number; y: number} } }).__engine;
    return engine.screenAtTile(rect.x0 + rect.w / 2, rect.y0 + rect.d / 2);
  }, rect);
  await page.mouse.click(point.x, point.y);
  await expect(page.getByTestId('edit-undo')).toBeEnabled();
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('saved')).toBeVisible();
  const saved: InitResponse = await (await api.request('/init')).json();
  expect(saved.gold?.balance).toBe(0);
  const fitted = saved.assets.find(a => a.fittedFrom === source.id)!;
  expect(fitted.footprint).toEqual([4, 3]);
  expect(saved.island.objects).toHaveLength(1);
  expect(saved.island.objects[0].assetId).toBe(fitted.id);
  expect(rectOf(saved.island.objects[0], fitted)).toEqual(rect);
  expect(saved.owned).toContain(source.id);
});

// A lot order saved before the workshop existed: its receipt still has a site, and My designs still delivers it.
test('a fitted delivery of an old lot order resurfaces after dismissing the oversized original and stays dismissed once accepted', async ({ page }) => {
  const viewer = 't2_dev', post = 'fit-notice', id = 'finished-cafe';
  const storageKey = 'lands:studio-receipt:' + viewer;
  const original = 'gen:notice', fitted = original + ':4x3';
  const asset = { ...getBuiltinAsset('builtin:cafe')!, id: fitted, creatorId: viewer, name: 'Harbor Cafe',
    footprint: [4, 3] as [number, number], fittedFrom: original };
  const job: StudioJobDTO = { id, status: 'ready', prompt: '4x3 cafe', createdAt: 1234,
    site: { islandId: post, x0: 25, y0: 25, w: 4, d: 3 },
    result: { asset, charged: 50, gold: { balance: 50, sandbox: true, freeDesignAt: 0 } } };
  await page.route('**/api/assets/jobs', route => route.fulfill({ json: { job } }));
  await page.addInitScript(({ storageKey, id }) => {
    if (!localStorage.getItem(storageKey)) localStorage.setItem(storageKey, id + ':1234:ready');
  }, { storageKey, id });
  await openGame(page, 'quality=low&post=' + post);
  const openShelf = async () => {
    await page.getByTestId('tool-market').click();
    await page.getByTestId('market-tab-mine').click();
    await expect(page.getByTestId('mine-' + fitted)).toBeVisible();
  };
  await openShelf();
  await page.getByTestId('studio-delivery-inspect').click();
  await page.getByTestId('studio-delivery-relocate').click();
  expect(await page.evaluate(k => localStorage.getItem(k), storageKey)).toBe(id + ':1234:ready:' + fitted);
  await page.reload();
  await openShelf();
  await expect(page.getByTestId('studio-delivery-inspect')).toHaveCount(0);
});
