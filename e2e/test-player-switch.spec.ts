import { expect, test } from '@playwright/test';
import { openGame } from './helpers';

test('a test tab keeps the server-confirmed visitor when storage or forwarded headers are unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'islands.testPlayer') throw new DOMException('Storage unavailable', 'SecurityError');
      return write.call(this, key, value);
    };
  });
  await page.route('**/api/**', route => {
    const headers = { ...route.request().headers() };
    delete headers['x-test-player'];
    return route.continue({ headers });
  });
  await openGame(page, 'land=1&testplayers=1&user=harbor_mod&post=switch-' + Date.now());
  const visitor = page.waitForResponse(response => new URL(response.url()).pathname === '/api/init' && new URL(response.url()).searchParams.get('landsPlayer') === '2');
  await page.getByTestId('test-player-2').click();
  const reply = await visitor;
  expect((await reply.json()).viewer.username).toBe('harbor_mod_player2');
  expect(reply.headers()['cache-control']).toContain('no-store');
  await expect(page.getByTestId('test-player-2')).toHaveClass('is-on');
  if (await page.getByTestId('welcome-skip').isVisible()) await page.getByTestId('welcome-skip').click();
  await page.reload();
  await expect(page.getByTestId('test-player-2')).toHaveClass('is-on');
  await page.getByTestId('test-player-0').click();
  await expect(page.getByTestId('test-player-0')).toHaveClass('is-on');
});
