import { test } from '@playwright/test';
import { engineStats, openGame, openSplash, waitFrames } from './helpers';

/**
 * Captures the art-direction review shots into e2e/shots/. These are looked at
 * by a human (or the agent) — see ART_DIRECTION.md for the checklist.
 */
const OUT = 'e2e/shots';

test('review shots: desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors = await openGame(page);
  await waitFrames(page, 40);
  await page.screenshot({ path: `${OUT}/01-overview-day.png` });
  console.log('stats', JSON.stringify(await engineStats(page)), 'errors', JSON.stringify(errors));

  // Close-up on the plaza.
  await page.mouse.move(720, 450);
  for (let i = 0; i < 9; i++) await page.mouse.wheel(0, -240);
  await waitFrames(page, 70);
  await page.screenshot({ path: `${OUT}/02-closeup-day.png` });

  await page.getByTestId('clock').click();
  await page.getByTestId('mood-golden').click();
  await waitFrames(page, 130);
  await page.getByTestId('clock').click();
  await page.screenshot({ path: `${OUT}/03-closeup-golden.png` });

  await page.getByTestId('clock').click();
  await page.getByTestId('mood-dusk').click();
  await page.getByTestId('clock').click();
  await waitFrames(page, 130);
  await page.screenshot({ path: `${OUT}/04-closeup-dusk.png` });

  await page.getByTestId('tool-overview').click();
  await waitFrames(page, 110);
  await page.screenshot({ path: `${OUT}/05-overview-dusk.png` });

  await page.getByTestId('clock').click();
  await page.getByTestId('mood-day').click();
  await page.getByTestId('clock').click();
  await page.getByTestId('tool-build').click();
  await waitFrames(page, 130);
  await page.screenshot({ path: `${OUT}/06-overview-grid.png` });
});

test('review shots: phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await openGame(page, 'adaptive=0&quality=medium');
  await waitFrames(page, 40);
  await page.screenshot({ path: `${OUT}/07-phone-day.png` });
  console.log('phone stats', JSON.stringify(await engineStats(page)));
});

test('review shots: inline feed view', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const [width, file] of [[720, '08-inline'], [390, '08-inline-phone']] as const) {
    await page.setViewportSize({ width, height: 512 });
    await openSplash(page);
    await page.evaluate(() => Promise.all(Array.from(document.images, image => image.decode())));
    await page.screenshot({ path: `${OUT}/${file}.png` });
  }
});
