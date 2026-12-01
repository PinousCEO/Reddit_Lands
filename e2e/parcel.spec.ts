import { expect, test } from '@playwright/test';
import { openGame, waitFrames } from './helpers';
import type { IslandDTO } from '../src/shared/api/contracts';

test('seller lists a plot above appraisal and another player buys it at the displayed price', async ({ page }) => {
  const post = 'parcel-' + Date.now();
  const seller = 's' + Date.now().toString(36);
  const buyer = 'b' + Date.now().toString(36);
  const headers = { 'x-dev-post': post, 'x-dev-user': seller };
  const { island } = await (await page.request.get('/api/init', { headers })).json();
  let claimId = '';
  for (let x = 2; x < island.grid.w - 3 && !claimId; x++) {
    const buy = await page.request.post('/api/land/buy', { headers, data: {
      revision: island.revision, x0: x, y0: 3, w: 2, d: 2, expectedPrice: 0,
    } });
    if (buy.ok()) claimId = (await buy.json()).island.claims[0].id;
  }
  expect(claimId).toBeTruthy();
  const open = async (user: string) => {
    await openGame(page, `land=1&post=${post}&user=${user}&quality=low`);
    await page.getByTestId('tool-market').click();
    await page.getByTestId('market-tab-land').click();
  };
  await open(seller);
  const parcel = page.getByTestId('parcel-' + claimId);
  const input = parcel.getByRole('spinbutton', { name: 'Asking price' });
  const asking = Number(await input.inputValue()) + 300;
  await input.fill(String(asking));
  await parcel.getByRole('button', { name: 'List plot' }).click();
  await expect(page.getByRole('status')).toContainText('asking price is live');
  await open(buyer);
  await expect(parcel).toContainText('u/' + seller);
  await page.setViewportSize({ width: 390, height: 844 });
  await parcel.screenshot({ path: 'e2e/shots/parcel-listing.png' });
  await parcel.getByRole('button', { name: /Buy/i }).click();
  await expect(parcel).toContainText('Your land');
  await expect(page.getByTestId('market-coins')).toHaveText((5000 - asking).toLocaleString('en-US'));
  const sellerState = await (await page.request.get('/api/init', { headers })).json();
  expect(sellerState.wallet.balance).toBe(5000 + asking);
  expect(sellerState.island.claims[0].ownerName).toBe(buyer);
});

test('tapping an unbuilt off-market plot on the island opens its owner-signed guestbook', async ({ page }) => {
  const post = 'map-guestbook-' + Date.now();
  const headers = { 'x-dev-post': post, 'x-dev-user': 'gardener' };
  const { island } = await (await page.request.get('/api/init', { headers })).json() as { island: IslandDTO };
  const { w, h, t } = island.grid;
  const sites: { x: number; y: number; clearance: number }[] = [];
  for (let y = 8; y < h - 8; y++) for (let x = 8; x < w - 8; x++) {
    if (t[y * w + x] !== '1') continue;
    const clearance = Math.min(...island.objects.map(o => Math.hypot(o.x - x - 0.5, o.z - y - 0.5)));
    if (clearance > 2) sites.push({ x, y, clearance });
  }
  const site = sites.sort((a, b) => b.clearance - a.clearance)[0];
  expect(site).toBeTruthy();
  const purchase = await page.request.post('/api/land/buy', { headers, data: {
    revision: island.revision, x0: site.x - 1, y0: site.y - 1, w: 3, d: 3, expectedPrice: 0,
  } });
  expect(purchase.ok()).toBe(true);
  const plot = (await purchase.json()).island.claims[0];
  expect(plot.askingPrice).toBeUndefined();
  const note = 'First wildflower seeds go in this weekend.';
  expect((await page.request.post('/api/land/guestbook/intro', { headers,
    data: { claimId: plot.id, text: note, requestId: 'map-intro' } })).ok()).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors = await openGame(page, `land=1&post=${post}&user=neighbor&quality=low`);
  type MapEngine = {
    focusLand(claims: { x0: number; y0: number; w: number; d: number }[]): void;
    screenAtTile(x: number, z: number): { x: number; y: number } | null;
    pickAt(x: number, y: number): unknown;
  };
  await page.evaluate(plot => (window as unknown as { __engine: MapEngine }).__engine.focusLand([plot]), plot);
  await waitFrames(page, 100);
  const screen = await page.evaluate(({x, y}) => {
    const engine = (window as unknown as { __engine: MapEngine }).__engine;
    for (const dx of [0, -1, 1]) for (const dz of [0, -1, 1]) {
      const point = engine.screenAtTile(x + dx + 0.5, y + dz + 0.5);
      if (point && document.elementFromPoint(point.x, point.y) instanceof HTMLCanvasElement && !engine.pickAt(point.x, point.y)) return point;
    }
    return null;
  }, site);
  expect(screen).toBeTruthy();
  await page.mouse.click(screen!.x, screen!.y);
  const book = page.getByTestId('parcel-guestbook');
  await expect(book).toContainText(note);
  await expect(book.getByRole('button', { name: 'Message u/gardener' })).toBeVisible();
  await page.getByTestId('market').screenshot({ path: 'e2e/shots/parcel-map-guestbook.png' });
  expect(errors).toEqual([]);
});
