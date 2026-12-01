import { expect, test, type Page } from '@playwright/test';
import type { BusinessResponse, EconomyResponse, InitResponse } from '../src/shared/api/contracts';
import { visitLine } from '../src/shared/economy/chatter';
import { feedbackHint } from '../src/shared/economy/feedback';
import { openGame } from './helpers';
import { buildOwnedBuilding } from './ownedBuilding';

/** Capture the actual server response consumed by the game's normal polling action. */
const poll = async (page: Page) => {
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/api/economy'),
    page.evaluate(() => (window as unknown as { __game: { getState(): { pollEconomy(): Promise<void> } } }).__game.getState().pollEconomy()),
  ]);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as EconomyResponse).economy;
};

test('residents explain recorded shopping decisions and the shop card reports the corresponding counts', async ({ page }) => {
  const post = 'customer-feedback-demo';
  const user = 'coffeeowner';
  const headers = { 'x-dev-post': post, 'x-dev-user': user, 'x-dev-open-land': '1' };
  const cafe = await buildOwnedBuilding(page, headers, 'builtin:cafe');
  const init = (await (await page.request.get('/api/init', { headers })).json()) as InitResponse;
  const opening = await page.request.post('/api/business/validate', { headers, data: {
    objectId: cafe.id, description: 'A cafe. We serve coffee.',
  } });
  expect(opening.ok()).toBe(true);
  const opened = await opening.json() as BusinessResponse;
  const coffee = opened.business.report.approved[0];
  const price = async (n: number) => expect((await page.request.post('/api/business/price', { headers,
    data: { objectId: cafe.id, offerId: coffee.id, price: n } })).ok()).toBe(true);
  await price(coffee.priceRange[1]);
  // Start on a fresh accounting day after setting the price. Any earlier
  // discounted sales in this fixed island's history belong to a different day.
  const hour = (init.serverTime % 86_400_000) / 3_600_000;
  await page.request.get('/dev/advance?hours=' + (25 - hour));
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors = await openGame(page, `quality=low&adaptive=0&post=${post}&user=${user}`);
  // Sample enough high-price sales decisions to include actual refusals, even near a day boundary.
  let economy = init.economy;
  for (let sample = 0; sample < 3; sample++) {
    await page.request.get('/dev/advance?hours=3');
    economy = await poll(page);
    if (economy.places.find(p => p.objectId === cafe.id)?.customerFeedback.some(f => f.reason === 'price' && f.count >= 3)) break;
  }
  const place = economy.places.find(p => p.objectId === cafe.id)!;
  expect(place.customerFeedback).toEqual(expect.arrayContaining([expect.objectContaining({ reason: 'price' })]));
  const position = await page.evaluate(id => (window as unknown as { __engine: { screenPositionOf(id: string): { x: number; y: number } | null } }).__engine.screenPositionOf(id), cafe.id);
  await page.mouse.click(position!.x, position!.y);
  await page.getByTestId('act-info').click();
  const card = page.getByTestId('object-card');
  await card.getByText('What brings customers here?').click();
  const feedback = card.locator('.district-feedback li');
  const rows = place.customerFeedback;
  expect(rows.length).toBeGreaterThan(1);
  await expect(feedback).toHaveCount(rows.length);
  for (const [i, row] of rows.entries()) {
    await expect(feedback.nth(i)).toContainText(feedbackHint(row.reason));
    await expect(feedback.nth(i).locator('b')).toHaveText('×' + row.count.toLocaleString('en-US'));
  }
  await card.screenshot({ path: 'e2e/shots/customer-feedback-card.png' });
  await card.getByRole('button', { name: 'Close' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('object-actions')).toHaveCount(0);

  // With the minimum price, look for a newly settled bargain purchase, then
  // compare the visible resident's exact words to that event's item and amount.
  await price(coffee.priceRange[0]);
  const expected = new Set<string>();
  let words: string | null = null;
  for (let sample = 0; sample < 5 && !words; sample++) {
    const since = economy.recent.at(-1)?.seq ?? 0;
    await page.request.get('/dev/advance?hours=0.15');
    economy = await poll(page);
    const latest = economy.recent.filter(v => v.seq > since).slice(-6);
    for (const v of latest) {
      if (v.objectId === cafe.id && v.reason === 'value' && v.price === coffee.priceRange[0] && v.offer === coffee.name)
        expected.add(visitLine('value', place.label ?? place.name, v.offer, v.price, undefined, v.seq));
    }
    if (!expected.size) continue;
    // Residents reach the counter in walking order, which may differ from the
    // order of the sales in the response. Keep all previously observed receipts.
    const buyer = page.getByTestId('say-buyer');
    const matching = [...expected].map(line => buyer.getByText(line, { exact: true }));
    const spoken = matching.reduce((result, next) => result.or(next)).filter({ visible: true }).first();
    try {
      words = await spoken.innerText({ timeout: sample === 4 ? 30_000 : 6_000 });
    } catch (error) {
      if (!(error instanceof Error && error.name === 'TimeoutError')) throw error;
    }
  }
  expect(expected.has(words ?? ''), 'A resident described the price and item in a recorded café purchase').toBe(true);
  await page.screenshot({ path: 'e2e/shots/customer-feedback-bubble.png' });
  expect(errors).toEqual([]);
});
