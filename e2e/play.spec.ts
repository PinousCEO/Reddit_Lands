import { expect, test, type Page } from '@playwright/test';
import { openGame, openSplash, waitFrames } from './helpers';
import { buildOwnedBuilding } from './ownedBuilding';

/**
 * The game as a player meets it: welcome, residents walking, a business that
 * really earns while time passes, and the ledger that shows it.
 * Time is moved forward with the standalone server's dev clock (/dev/advance).
 */

type Handle = { screenPositionOf: (id: string) => { x: number; y: number } | null };

const coins = async (page: Page): Promise<number> => Number((await page.getByTestId('purse-coins').innerText()).replace(/[^0-9]/g, ''));

test('a first-time visitor enters from the feed, follows three animated lessons and starts playing', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = Date.now().toString(36);
  await openSplash(page, `quality=medium&time=day&post=play-welcome-${id}&user=learn_${id}`);
  const welcome = page.getByTestId('welcome');
  await expect(welcome).toHaveCount(0);
  await page.getByTestId('enter').click();
  await expect(welcome).toHaveAttribute('data-step', '1', { timeout: 15_000 });
  await expect(welcome.getByRole('heading')).toHaveText('Claim a patch of land');
  await expect(welcome.getByRole('heading')).toBeFocused();
  const running = () => welcome.evaluate(el => el.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length);
  await expect.poll(running).toBeGreaterThan(0);
  await page.screenshot({ path: 'e2e/shots/28-welcome.png' });
  await page.getByTestId('welcome-next').click();
  await expect(welcome.getByRole('heading')).toHaveText('Place your first building');
  await page.getByTestId('welcome-back').click();
  await expect(welcome).toHaveAttribute('data-step', '1');
  await page.getByTestId('welcome-next').click();
  await page.getByTestId('welcome-next').click();
  await expect(welcome.getByRole('heading')).toHaveText('Run your shop');
  await page.getByTestId('welcome-go').focus();
  await page.keyboard.press('Enter');
  await expect(welcome).toHaveCount(0);
  await page.getByTestId('tool-build').click();
  await expect(page.getByTestId('tool-land')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('tool-build')).toBeVisible({ timeout: 15_000 });
  await expect(welcome).toHaveCount(0);
});

test('a phone player can skip with reduced motion, then return on another device and island', async ({ page, browser }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const id = Date.now().toString(36);
  const query = `land=1&quality=medium&time=day&user=skip_${id}&welcome=1`;
  await openGame(page, `${query}&post=first-${id}`);
  const welcome = page.getByTestId('welcome');
  await expect(welcome).toBeInViewport();
  await expect.poll(() => welcome.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
  await page.getByTestId('welcome-next').click();
  await expect(page.getByTestId('welcome-skip')).toBeInViewport();
  await page.screenshot({ path: 'e2e/shots/28-welcome-phone.png' });
  await page.getByTestId('welcome-skip').click();
  await expect(welcome).toHaveCount(0);

  const otherDevice = await browser.newPage();
  try {
    await openGame(otherDevice, `${query}&post=second-${id}`);
    await expect(otherDevice.getByTestId('welcome')).toHaveCount(0);
    await otherDevice.getByTestId('tool-ledger').click();
    await expect(otherDevice.getByTestId('ledger')).toBeVisible();
  } finally {
    await otherDevice.close();
  }
});

test('residents live on the island and a licensed business earns while time passes', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const post = `play-${Date.now()}`;
  const user = `p${Date.now() % 100000000}`;
  const headers = { 'x-dev-post': post, 'x-dev-user': user, 'x-dev-open-land': '1' };
  const cafe = await buildOwnedBuilding(page, headers, 'builtin:cafe');
  const errors = await openGame(page, `adaptive=0&quality=medium&post=${post}&user=${user}`);
  await waitFrames(page, 20);

  // The ledger shows the island's residents and every place on it.
  await page.getByTestId('tool-ledger').click();
  await expect(page.getByTestId('ledger')).toBeVisible();
  expect(Number(await page.getByTestId('ledger-population').innerText())).toBeGreaterThanOrEqual(6);
  await expect(page.getByTestId('ledger')).toContainText('Lighthouse');
  // The café opened the day it stood: it is already one of the player's businesses.
  await expect(page.getByTestId('ledger')).toContainText('Your businesses');
  await expect(page.getByTestId(`ledger-row-${cafe.id}`)).toBeVisible();
  await page.getByTestId('ledger-close').click();

  // Residents render in one instanced mesh per outfit. Count all resident bodies once.
  await expect.poll(() => page.evaluate(() => {
    const e = (window as unknown as { __engine: { scene: { getObjectByName: (n: string) => { children: { name: string; count: number }[] } | undefined } } }).__engine;
    const meshes = e.scene.getObjectByName('residents')?.children ?? [];
    return meshes.reduce((n, m) => n + (m.name.startsWith('chibi-') && m.name !== 'chibi-staff' ? m.count : 0), 0);
  })).toBeGreaterThanOrEqual(6);

  // The café opened the day it stood: nobody has to say what it is.
  const start = await coins(page);
  const pos = await page.evaluate((id) => (window as unknown as { __engine: Handle }).__engine.screenPositionOf(id), cafe.id);
  if (!pos) throw new Error('no position');
  await page.mouse.click(pos.x, pos.y);
  await page.getByTestId('act-info').click();
  await expect(page.getByTestId('card-visitors')).toHaveText(/^\d+$/);
  await page.getByTestId('open-business').click();
  await expect(page.getByTestId('biz-mode')).toHaveText('Shop');
  await expect(page.getByTestId('offer-drink')).toContainText('Coffee');
  await expect(page.getByTestId('biz-text')).toHaveCount(0);
  await page.getByTestId('business-close').click();
  const afterSetup = await coins(page);
  // Setting up the cafe cost nothing.
  // (Free to set up. The cafe may already have sold something, so the purse can only have grown.)
  expect(afterSetup).toBeGreaterThanOrEqual(start);

  // Ten hours pass on the island.
  await page.request.get('/dev/advance?hours=10');
  await page.getByTestId('tool-ledger').click();
  await expect(page.getByTestId('ledger')).toContainText('Your businesses');
  const row = page.getByTestId(`ledger-row-${cafe.id}`);
  await expect(row).toContainText(`u/${user}`);
  await expect
    .poll(async () => Number((await page.getByTestId('ledger-visits').innerText()).replace(/[^0-9]/g, '')), { timeout: 10_000 })
    .toBeGreaterThan(0);
  const mine = Number((await page.getByTestId('ledger-mine').innerText()).replace(/[^0-9-]/g, ''));
  expect(mine).toBeGreaterThan(0);
  await page.waitForTimeout(700); // let the sheet finish sliding in
  await page.screenshot({ path: 'e2e/shots/29-ledger.png' });
  await page.getByTestId('ledger-close').click();

  // The income reached the wallet and was announced.
  expect(await coins(page)).toBeGreaterThan(afterSetup);
  await expect(page.getByTestId('income')).toBeVisible();
  // Today's money in and out for my businesses is on screen, and both are real numbers.
  const moneyIn = Number((await page.getByTestId('books-in').innerText()).replace(/[^0-9]/g, ''));
  const moneyOut = Number((await page.getByTestId('books-out').innerText()).replace(/[^0-9]/g, ''));
  expect(moneyIn).toBeGreaterThan(0);
  expect(moneyOut).toBeGreaterThan(0);
  // In minus out is what was earned. (More sales may have landed since the ledger was read, so it can only be more.)
  expect(moneyIn - moneyOut).toBeGreaterThanOrEqual(mine);
  await waitFrames(page, 30);
  await page.mouse.move(640, 420);
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -240);
  await waitFrames(page, 90);
  await page.screenshot({ path: 'e2e/shots/30-residents.png' });
  expect(errors).toEqual([]);
});
