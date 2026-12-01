import { expect, test } from '@playwright/test';
import { createMemoryKv } from '../src/server/adapters/memoryKv';
import { createApi } from '../src/server/app';
import { createIsland, storeIsland } from '../src/server/services/islandService';
import type { EconomyResponse } from '../src/shared/api/contracts';
import { openGame, waitFrames } from './helpers';
import { clickBuilding } from './ownedBuilding';

type CameraWindow = Window & { __engine: { focusObject(id: string): void } };

test('a visitor tapping an advert sees its whole ground range and the one shop it promotes', async ({ page }) => {
  const kv = createMemoryKv();
  const island = createIsland('shop-reach', Date.now());
  const center = island.grid.w / 2;
  const sign = { id: 'window-sign', assetId: 'builtin:signpost', x: center + .5, z: center + 2.5, rot: 0, scale: 1, owner: 't2_owner', ownerName: 'owner' };
  const cafe = { ...sign, id: 'quay-cafe', assetId: 'builtin:cafe', x: center - 1.5, z: center + .5 };
  const bakery = { ...sign, id: 'upper-bakery', assetId: 'builtin:bakery', x: center + 2.5, z: center - .5 };
  island.objects = [...island.objects.filter(o => Math.abs(o.x - center) > 4 || Math.abs(o.z - center) > 4), sign, cafe, bakery];
  island.claims = [{ id: 'quay', owner: sign.owner, ownerName: sign.ownerName, x0: center - 3, y0: center - 2, w: 7, d: 6 }];
  await storeIsland(kv, island);
  let viewer = 'owner';
  const api = createApi({ kv, getContext: () => ({ postId: island.id, userId: 't2_' + viewer, username: viewer, subredditName: 'dev' }) });
  for (const [building, description] of [[cafe, 'coffee and cake'], [bakery, 'bread and cakes']] as const) {
    const opened = await api.request('/business/validate', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ objectId: building.id, description }) });
    expect(opened.ok, await opened.text()).toBeTruthy();
  }
  viewer = 'visitor';
  const { economy }: EconomyResponse = await (await api.request('/economy')).json();
  const nearest = economy.places.find(p => p.objectId === cafe.id)!;
  expect(nearest.boostFrom).toContain('Signpost');
  expect(economy.places.find(p => p.objectId === bakery.id)?.boostFrom).not.toContain('Signpost');
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const req = route.request(), url = new URL(req.url());
    const response = await api.request(url.pathname.slice(4) + url.search, { method: req.method(), headers: req.headers(), body: req.postData() ?? undefined });
    await route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() });
  });
  await page.setViewportSize({ width: 390, height: 780 });
  await openGame(page, 'land=1&adaptive=0&quality=medium');
  await page.evaluate(id => (window as unknown as CameraWindow).__engine.focusObject(id), sign.id);
  await waitFrames(page, 90);
  await clickBuilding(page, sign.id);
  const effect = page.getByTestId('reach-effect');
  await expect(effect).toBeVisible();
  await expect(page.getByTestId('reach-label')).toHaveText(`Reaches 5 tiles · Promotes ${nearest.label ?? nearest.name}`);
  await expect(effect.locator('[data-shop]')).toHaveCount(1);
  await expect(effect.locator('[data-shop]')).toHaveAttribute('data-shop', cafe.id);
  await expect(page.locator('.place-tag[data-reached]')).toHaveAttribute('data-id', cafe.id);
  await expect(effect).toHaveCSS('pointer-events', 'none');
  await expect(page.getByTestId('reach-boundary')).toHaveAttribute('d', /^M.*Z$/);
  const onScreen = await effect.locator('.reach__edge').boundingBox();
  expect(onScreen!.x).toBeGreaterThan(0);
  expect(onScreen!.x + onScreen!.width).toBeLessThan(390);
  await page.getByTestId('building-summary').evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
  await page.screenshot({ path: 'e2e/shots/promo-reach-phone.png' });
  const before = await page.getByTestId('reach-boundary').getAttribute('d');
  await page.mouse.move(195, 325);
  await page.mouse.wheel(0, 160);
  await expect(page.getByTestId('reach-boundary')).not.toHaveAttribute('d', before!);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(effect.locator('.reach__trail')).toHaveCSS('animation-name', 'none');
  await expect(effect.locator('.reach__spark')).toHaveCSS('animation-name', 'none');
  await page.getByTestId('building-summary').getByRole('button', { name: 'Close', exact: true }).click();
  await expect(effect).toHaveCount(0);
  viewer = 'owner';
  await page.setViewportSize({ width: 1120, height: 740 });
  await openGame(page, 'land=1&adaptive=0&quality=medium');
  await clickBuilding(page, sign.id);
  await expect(page.getByTestId('act-name')).toBeVisible();
  await expect(page.getByTestId('reach-label')).toContainText(nearest.label ?? nearest.name);
  await expect(effect.locator('[data-shop]')).toHaveCount(1);
  await waitFrames(page, 90);
  await page.screenshot({ path: 'e2e/shots/promo-reach-desktop.png' });
});
