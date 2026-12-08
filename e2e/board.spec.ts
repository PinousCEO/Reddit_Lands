import { expect, test } from '@playwright/test';
import { openGame } from './helpers';
import { buildOwnedBuilding } from './ownedBuilding';

/** A new island day opens with yesterday's result card; these tests are about what is under it. */
const dismissDayCard = async (page: import('@playwright/test').Page): Promise<void> => {
  const close = page.getByTestId('day-card-close');
  if (await close.count()) await close.click();
};

const coins = async (page: import('@playwright/test').Page): Promise<number> => Number((await page.getByTestId('purse-coins').innerText()).replace(/[^0-9]/g, ''));

test('the island board shows what the island is becoming and pays a met request once', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const post = `board-${Date.now()}`;
  const user = `b${Date.now() % 100000000}`;
  const headers = { 'x-dev-post': post, 'x-dev-user': user, 'x-dev-open-land': '1' };
  const query = `adaptive=0&quality=medium&post=${post}&user=${user}`;
  const errors = await openGame(page, query);

  // The tag says what the island is and how far it is from the next level.
  await expect(page.getByTestId('tag-level')).toHaveText('Hamlet');
  await expect(page.getByTestId('tag-growth')).toContainText('/50');
  await expect(page.getByTestId('tag-ready')).toHaveCount(0);
  await page.getByTestId('board-open').click();
  const board = page.getByTestId('board');
  await expect(board).toBeVisible();
  await expect(page.getByTestId('board-level')).toHaveText('Hamlet');
  await expect(page.getByTestId('board-next')).toContainText('more and this island becomes a Village');
  // Three requests: something to build, and two about the day's trade. Nothing can be collected yet.
  await expect(board.locator('[data-testid^="board-request-"]')).toHaveCount(3);
  await expect(page.getByTestId('board-request-build')).toContainText('Add something new to the island');
  await expect(page.getByTestId('board-progress-build')).toHaveText('0 / 1');
  await expect(page.getByTestId('board-collect-build')).toBeDisabled();
  await expect(page.getByTestId('board-bonus-collect')).toBeDisabled();
  await expect(page.getByTestId('board-resets')).toContainText('New requests in');
  await page.waitForTimeout(700);
  await page.screenshot({ path: 'e2e/shots/board-hamlet.png' });
  await page.getByTestId('board-close').click();
  await expect(board).toHaveCount(0);

  // The player builds something. Back on the island, the tag says something waits, and it is paid once.
  await buildOwnedBuilding(page, headers, 'builtin:cafe');
  await openGame(page, query);
  await expect(page.getByTestId('tag-ready')).toHaveText('+1');
  const before = await coins(page);
  await page.getByTestId('board-open').click();
  await expect(page.getByTestId('board-progress-build')).toHaveText('1 / 1');
  const reward = Number((await page.getByTestId('board-request-build').locator('.board-row__reward').innerText()).replace(/[^0-9]/g, ''));
  expect(reward).toBeGreaterThan(0);
  await page.getByTestId('board-collect-build').click();
  await expect(page.getByTestId('board-done-build')).toBeVisible();
  await expect(page.getByTestId('board-collect-build')).toHaveCount(0);
  // The café opened the moment it stood, so a sale or two may land while the reward is collected: the reward is
  // paid once, and whatever comes on top is far less than a second reward.
  await expect.poll(() => coins(page)).toBeGreaterThanOrEqual(before + reward);
  expect(await coins(page)).toBeLessThan(before + reward * 2);
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'e2e/shots/board-collected.png' });
  await page.getByTestId('board-close').click();
  await expect(page.getByTestId('tag-ready')).toHaveCount(0);

  // On a phone the board fits the screen: nothing runs off the side and every button can be reached.
  await page.setViewportSize({ width: 390, height: 740 });
  await page.getByTestId('board-open').click();
  await expect(board).toBeVisible();
  await page.waitForTimeout(700);
  const sheet = (await board.boundingBox())!;
  expect(sheet.x).toBeGreaterThanOrEqual(0);
  expect(sheet.x + sheet.width).toBeLessThanOrEqual(390);
  for (const row of await board.locator('.board-row').all()) {
    const box = (await row.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(sheet.x);
    expect(box.x + box.width).toBeLessThanOrEqual(sheet.x + sheet.width + 0.5);
    expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  await page.screenshot({ path: 'e2e/shots/board-phone.png' });
  expect(errors).toEqual([]);
});

test('tips pile up over an open shop and one tap on the coin collects them', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const post = `tips-${Date.now()}`;
  const user = `t${Date.now() % 100000000}`;
  const headers = { 'x-dev-post': post, 'x-dev-user': user, 'x-dev-open-land': '1' };
  const query = `adaptive=0&quality=medium&post=${post}&user=${user}`;
  const errors = await openGame(page, query);
  const cafe = await buildOwnedBuilding(page, headers, 'builtin:cafe');
  expect((await page.request.post('/api/business/validate', { headers, data: { objectId: cafe.id, description: 'Coffee, cake and sandwiches' } })).ok()).toBe(true);
  // Nothing sold yet: no coin over the shop.
  await openGame(page, query);
  await expect(page.getByTestId(`tip-jar-${cafe.id}`)).toHaveCount(0);

  // Half a day of trade later the guests have left tips.
  expect((await page.request.get('/dev/advance?hours=12')).ok()).toBe(true);
  await openGame(page, query);
  await dismissDayCard(page);
  const jar = page.getByTestId(`tip-jar-${cafe.id}`);
  await expect(jar).toBeVisible();
  const waiting = Number((await jar.innerText()).replace(/[^0-9]/g, ''));
  expect(waiting).toBeGreaterThan(0);
  expect(waiting).toBeLessThanOrEqual(120);
  await page.waitForTimeout(600);
  await page.screenshot({ path: 'e2e/shots/tip-jar.png' });
  const before = await coins(page);
  // The coin bobs up and down; the tap goes to where it is.
  await jar.click({ force: true });
  await expect(page.getByTestId('tip-gain')).toContainText(`+${waiting}`);
  await expect(jar).toHaveCount(0);
  await expect.poll(() => coins(page)).toBeGreaterThanOrEqual(before + waiting);
  // Collected once: the same takings do not fill the jar again.
  await openGame(page, query);
  const again = page.getByTestId(`tip-jar-${cafe.id}`);
  if (await again.count()) expect(Number((await again.innerText()).replace(/[^0-9]/g, ''))).toBeLessThan(waiting);

  // On a phone the coin is still there to tap.
  expect((await page.request.get('/dev/advance?hours=6')).ok()).toBe(true);
  await page.setViewportSize({ width: 390, height: 740 });
  await openGame(page, query);
  await dismissDayCard(page);
  await expect(page.getByTestId(`tip-jar-${cafe.id}`)).toBeVisible();
  await page.waitForTimeout(600);
  await page.screenshot({ path: 'e2e/shots/tip-jar-phone.png' });
  expect(errors).toEqual([]);
});

test('a shop shows its stars and gauge under its name, and moves up a grade only when the gauge is full', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const post = `grade-${Date.now()}`;
  const user = `g${Date.now() % 100000000}`;
  const headers = { 'x-dev-post': post, 'x-dev-user': user, 'x-dev-open-land': '1' };
  const query = `adaptive=0&quality=medium&post=${post}&user=${user}`;
  const errors = await openGame(page, query);
  const cafe = await buildOwnedBuilding(page, headers, 'builtin:cafe');
  expect((await page.request.post('/api/business/validate', { headers, data: { objectId: cafe.id, description: 'Coffee, cake and sandwiches' } })).ok()).toBe(true);
  const openSheet = (): Promise<void> => page.evaluate((id) => (window as unknown as { __game: { getState: () => { openBusiness: (id: string) => void } } }).__game.getState().openBusiness(id), cafe.id);

  // A new shop: one star under its name, an empty gauge, and no moving up yet.
  await openGame(page, query);
  const roof = page.locator('.place-tag [data-testid="place-grade"]');
  await expect(roof).toHaveAttribute('data-grade', '1');
  await expect(roof.locator('.grade__stars i.is-on')).toHaveCount(1);
  await expect(roof.locator('.grade__bar')).toBeVisible();
  await openSheet();
  await expect(page.getByTestId('grade-progress')).toHaveText('0 / 40');
  await expect(page.getByTestId('grade-up')).toBeDisabled();
  await page.getByTestId('business-close').click();

  // Half a day of guests fills the gauge: the roof shows it full, and now the shop may move up.
  expect((await page.request.get('/dev/advance?hours=12')).ok()).toBe(true);
  await openGame(page, query);
  await dismissDayCard(page);
  await expect(roof).toHaveClass(/is-full/);
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'e2e/shots/grade-roof.png' });
  await openSheet();
  await expect(page.getByTestId('grade-progress')).toHaveText('40 / 40');
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'e2e/shots/grade-sheet.png' });
  const before = await coins(page);
  await page.getByTestId('grade-up').click();
  await expect(page.getByTestId('grade-progress')).toHaveText('0 / 150');
  await expect(page.getByTestId('grade-up')).toBeDisabled();
  await expect.poll(() => coins(page)).toBeLessThanOrEqual(before - 300 + 200);
  await page.getByTestId('business-close').click();
  await expect(roof).toHaveAttribute('data-grade', '2');
  await expect(roof.locator('.grade__stars i.is-on')).toHaveCount(2);

  await page.setViewportSize({ width: 390, height: 740 });
  await openGame(page, query);
  await expect(roof).toHaveAttribute('data-grade', '2');
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'e2e/shots/grade-phone.png' });
  expect(errors).toEqual([]);
});

test.describe('returning to the island', () => {
  test.use({ hasTouch: true });
  test('today’s one thing sits under the island’s tag, and a new day opens with yesterday’s result', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const post = `today-${Date.now()}`;
    const user = `d${Date.now() % 100000000}`;
    const headers = { 'x-dev-post': post, 'x-dev-user': user, 'x-dev-open-land': '1' };
    const query = `adaptive=0&quality=medium&post=${post}&user=${user}`;
    const errors = await openGame(page, query);
    // One line under the tag: none of three done, the building request first, and what it pays.
    const today = page.getByTestId('today');
    await expect(today).toBeVisible();
    await expect(today.locator('.today__count')).toHaveText('0/3');
    await expect(page.getByTestId('today-progress')).toHaveText('0/1');
    await expect(page.getByTestId('day-card')).toHaveCount(0);
    const tag = (await page.getByTestId('island-tag').boundingBox())!;
    const pill = (await today.boundingBox())!;
    expect(pill.y).toBeGreaterThanOrEqual(tag.y + tag.height - 12);

    // The player builds and opens a shop: the request is met, and the line asks to be tapped.
    const cafe = await buildOwnedBuilding(page, headers, 'builtin:cafe');
    expect((await page.request.post('/api/business/validate', { headers, data: { objectId: cafe.id, description: 'Coffee, cake and sandwiches' } })).ok()).toBe(true);
    await openGame(page, query);
    await expect(today).toHaveClass(/is-ready/);
    await today.click();
    await expect(page.getByTestId('board')).toBeVisible();
    await page.getByTestId('board-collect-build').click();
    await page.getByTestId('board-close').click();
    await expect(today.locator('.today__count')).toHaveText('1/3');
    await expect(today).not.toHaveClass(/is-ready/);
    await page.waitForTimeout(400);
    await page.screenshot({ path: 'e2e/shots/today-pill.png' });

    // More than a day later, back in the same browser: one card says how yesterday went.
    expect((await page.request.get('/dev/advance?hours=30')).ok()).toBe(true);
    await openGame(page, query);
    const card = page.getByTestId('day-card');
    await expect(card).toBeVisible();
    await expect(page.getByTestId('day-card-net')).toHaveText(/^[+−][\d,]+$/);
    await expect(today.locator('.today__count')).toHaveText('0/3');
    await page.waitForTimeout(700);
    await page.screenshot({ path: 'e2e/shots/day-card.png' });
    // Its one button leads to today's requests.
    await page.getByTestId('day-card-go').click();
    await expect(card).toHaveCount(0);
    await expect(page.getByTestId('board')).toBeVisible();
    await page.getByTestId('board-close').click();
    // It is shown once a day.
    await openGame(page, query);
    await expect(page.getByTestId('today')).toBeVisible();
    await expect(card).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 740 });
    expect((await page.request.get('/dev/advance?hours=24')).ok()).toBe(true);
    await openGame(page, query);
    await expect(card).toBeVisible();
    const box = (await card.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await page.waitForTimeout(700);
    await page.screenshot({ path: 'e2e/shots/day-card-phone.png' });
    const close = page.getByTestId('day-card-close');
    for (const width of [390, 360, 320]) {
      await page.setViewportSize({ width, height: 740 });
      await close.tap({ trial: true });
    }
    await close.tap();
    await expect(card).toHaveCount(0);
    await expect(page.getByTestId('ledger')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test('late 3D startup preserves a gift and the former operator sees yesterday’s own figures', async ({ page }) => {
  const post = 'slow-arrival-gift-' + Date.now();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(id => localStorage.setItem('lands:seen-day:t2_former:' + id, '1'), post);
  await page.route('**/api/init', async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.firstVisit = false;
    data.daily = { amount: 600, streak: 2 };
    data.economy.ownerNet.t2_former = { today: 0, yesterday: 4594, visitorsYesterday: 661, salesYesterday: 458, revenue: 0, costs: 0 };
    await route.fulfill({ response, json: data });
  });
  await page.route(/IslandCanvas[^/]*\.(tsx|js)(?:\?|$)/, async route => {
    await new Promise(resolve => setTimeout(resolve, 8000));
    await route.continue();
  });
  await page.goto('/game.html?user=former&quality=medium&post=' + post);
  const card = page.getByTestId('day-card');
  await expect(card).toBeVisible({ timeout: 25_000 });
  await expect(card.locator('.day-card__facts')).toContainText('661');
  await expect(card.locator('.day-card__facts')).toContainText('458');
  await expect(card.getByTestId('daily-gift')).toContainText('+600');
  await expect(card.getByTestId('daily-gift')).toHaveCount(0, { timeout: 10_000 });
});
