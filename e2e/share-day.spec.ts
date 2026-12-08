import { expect, test } from '@playwright/test';
import { openGame } from './helpers';
import { buildOwnedBuilding } from './ownedBuilding';

test('a shop owner shares the day in the comments once; a newcomer is not offered it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const post = `share-${Date.now()}`;
  const user = `s${Date.now() % 100000000}`;
  const headers = { 'x-dev-post': post, 'x-dev-user': user, 'x-dev-open-land': '1' };
  const query = `adaptive=0&quality=medium&post=${post}&user=${user}`;
  const errors = await openGame(page, query);

  // With no shop there is no day to share: neither the ledger nor the request board offers it.
  await page.getByTestId('tool-ledger').click();
  await expect(page.getByTestId('ledger')).toBeVisible();
  await expect(page.getByTestId('share-day')).toHaveCount(0);
  await page.getByTestId('ledger-close').click();

  // A café opens the moment it stands. Now the ledger offers to share the day.
  await buildOwnedBuilding(page, headers, 'builtin:cafe');
  await openGame(page, query);
  const dayCard = page.getByTestId('day-card-close');
  if (await dayCard.count()) await dayCard.click();
  await page.getByTestId('tool-ledger').click();
  const card = page.getByTestId('share-day');
  await expect(card).toHaveAttribute('data-shared', 'false');
  await expect(card).toContainText('Share your day');
  await card.scrollIntoViewIfNeeded();
  await card.screenshot({ path: 'e2e/shots/share-day-offer.png' });
  await page.getByTestId('share-day-go').click();

  // It is posted once: the button is gone, the card says what was posted, and the standalone game says that
  // it has no comments to post to (on Reddit a "View comment" button leads to the reply instead).
  await expect(card).toHaveAttribute('data-shared', 'true');
  await expect(page.getByTestId('share-day-go')).toHaveCount(0);
  await expect(page.getByTestId('share-day-lines')).toContainText('1 place open');
  await expect(page.getByTestId('share-day-lines')).toContainText('island requests met');
  await expect(page.getByTestId('share-day-mock')).toBeVisible();
  await expect(page.getByTestId('share-day-view')).toHaveCount(0);
  await card.screenshot({ path: 'e2e/shots/share-day-shared.png' });
  await page.getByTestId('ledger-close').click();

  // The request board shows the same card, and a reload does not offer it again today.
  await page.getByTestId('board-open').click();
  await expect(page.getByTestId('board').getByTestId('share-day')).toHaveAttribute('data-shared', 'true');
  await page.getByTestId('board-close').click();
  await openGame(page, query);
  if (await dayCard.count()) await dayCard.click();
  await page.getByTestId('tool-ledger').click();
  await expect(page.getByTestId('share-day')).toHaveAttribute('data-shared', 'true');
  await expect(page.getByTestId('share-day-go')).toHaveCount(0);

  // On a phone the card keeps inside the sheet.
  await page.setViewportSize({ width: 390, height: 740 });
  const box = (await page.getByTestId('share-day').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(errors).toEqual([]);
});
