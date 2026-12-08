import { expect, test } from '@playwright/test';
import { openGame } from './helpers';

test('leaving while a hooked fish is being reeled in still records the catch', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  // A fixed island keeps the keyboard aim on open water; a new angler starts with an empty journal.
  const user = 'reeler' + Date.now().toString(36);
  const errors = await openGame(page, `user=${user}&post=quiet-shore&quality=medium`);
  const dayCard = page.getByTestId('day-card-close');
  if (await dayCard.isVisible()) await dayCard.click();
  await page.getByTestId('tool-fish').click();
  await page.getByTestId('fish-start').click();
  const view = page.getByTestId('fishing');
  await expect(view).toHaveAttribute('data-phase', 'ready');
  await page.waitForFunction('!window.__engine.rig.isMoving()');
  const water = page.getByTestId('fish-water');
  await water.press('ArrowRight');
  await water.press('Enter');
  await expect(view).toHaveAttribute('data-phase', 'waiting');
  await page.waitForFunction(
    () => document.querySelector('[data-testid="fishing"]')?.getAttribute('data-phase') === 'bite',
    null,
    { timeout: 30000 }
  );
  await page.getByTestId('fish-action').press('Enter');
  await expect(view).toHaveAttribute('data-phase', 'landing');
  await expect(view).toContainText('On the line!');
  const landing = page.waitForResponse((r) => r.url().endsWith('/api/fishing/land'));
  await page.getByTestId('fish-close').click();
  await expect(view).toHaveCount(0);
  const response = await landing;
  expect(response.status()).toBe(200);
  const { champion, journal } = (await response.json()) as {
    champion: { cm: number };
    journal: Record<string, { count: number; best: number }>;
  };
  const [species, entry] = Object.entries(journal)[0];
  expect(Object.keys(journal)).toHaveLength(1);
  expect(entry.count).toBe(1);
  // The aquarium on the island and the reopened journal both show it.
  await expect
    .poll(() => page.evaluate('window.__engine.scene.getObjectByName("island-fishing-record")?.userData.record?.cm'))
    .toBe(champion.cm);
  await page.getByTestId('tool-fish').click();
  await page.getByTestId('fish-book').click();
  const row = page.getByTestId('fish-journal').getByText(species, { exact: true }).locator('..');
  await expect(row).toContainText('1 caught · Best ' + entry.best + ' cm');
  expect(errors).toEqual([]);
});
