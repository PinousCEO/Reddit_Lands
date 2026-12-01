import { expect, test } from '@playwright/test';
import { openGame, waitFrames } from './helpers';
import { buildOwnedBuilding, clickBuilding } from './ownedBuilding';
import type { IslandDTO } from '../src/shared/api/contracts';

test.use({ hasTouch: true });

test('Player 2 can sign Player 1’s unopened building directly from the island', async ({ page, context }) => {
  const owner = 'guestbooktester';
  const post = 'two-slots-book-' + Date.now();
  const headers = { 'x-dev-post': post, 'x-dev-user': owner, 'x-dev-open-land': '1' };
  const cafe = await buildOwnedBuilding(page, headers, 'builtin:cafe');
  const query = `land=1&quality=low&testplayers=1&user=${owner}&post=${post}`;
  const player2 = await context.newPage();
  await player2.setViewportSize({ width: 390, height: 680 });
  await openGame(player2, query);
  await player2.getByTestId('test-player-2').click();
  await expect(player2.getByTestId('test-player-2')).toHaveClass('is-on');
  const skip = player2.getByTestId('welcome-skip');
  if (await skip.isVisible()) await skip.click();
  const focus = async (p: typeof page) => {
    type GameWindow = Window & { __engine: { focusObject(id: string): void } };
    await p.waitForFunction(() => !!(window as unknown as GameWindow).__engine);
    await p.evaluate(id => (window as unknown as GameWindow).__engine.focusObject(id), cafe.id);
    await waitFrames(p, 65);
    await clickBuilding(p, cafe.id);
  };
  // Tap what a phone visitor sees on the island at its initial camera position.
  await player2.locator(`.place-tag[data-id="${cafe.id}"]`).tap();
  const summary = player2.getByTestId('building-summary');
  await expect(summary.getByTestId('card-owner')).toHaveText('u/' + owner);
  for (const width of [390, 960]) {
    await player2.setViewportSize({ width, height: 680 });
    await expect(summary.getByRole('button', { name: 'Write in the guestbook' })).toBeInViewport();
    const overlaps = () => summary.evaluate(el => {
      const a = el.getBoundingClientRect();
      return [...document.querySelectorAll('.purse,.books,.moods,.dock')].filter(control => {
        const b = control.getBoundingClientRect();
        return b.width > 0 && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      }).map(control => ({ name: control.className, box: control.getBoundingClientRect().toJSON(), summary: a.toJSON() }));
    });
    await expect.poll(overlaps, { message: 'Controls covered at width ' + width }).toEqual([]);
  }
  await player2.setViewportSize({ width: 390, height: 680 });
  await player2.screenshot({ path: 'e2e/shots/guestbook-visitor-building.png', animations: 'disabled' });
  const start = summary.getByRole('button', { name: 'Write in the guestbook' });
  await start.tap();
  const writer = player2.getByRole('dialog', { name: 'Write in the guestbook' });
  const field = writer.getByRole('textbox', { name: 'Your public note' });
  const submit = writer.getByRole('button', { name: 'Sign the guestbook' });
  await expect(field).toBeFocused();
  await expect(writer.getByRole('heading')).toHaveText('Seaside Cafe');
  await expect(writer).toContainText('u/' + owner);
  const note = 'Player 2 stopped by before opening day.\n해 질 때 다시 들를게요!';
  await field.fill(note);
  await player2.screenshot({ path: 'e2e/shots/guestbook-writing-phone.png', animations: 'disabled' });
  for (const [width, height, minWidth, minHeight] of [[390, 680, 350, 350], [320, 370, 280, 125], [960, 680, 500, 300]]) {
    // Small visible viewport simulates the area left above a phone keyboard.
    await player2.setViewportSize({ width, height });
    await expect.poll(async () => {
      const input = await field.boundingBox(), button = await submit.boundingBox();
      return !!input && !!button && input.width >= minWidth && input.height >= minHeight
        && input.y >= 0 && input.y + input.height <= button.y && button.y + button.height <= height;
    }, { message: 'Room to write and submit at ' + width + '×' + height }).toBe(true);
    if (width === 320) await player2.screenshot({ path: 'e2e/shots/guestbook-writing-short.png', animations: 'disabled' });
    if (width === 960) await player2.screenshot({ path: 'e2e/shots/guestbook-writing-desktop.png', animations: 'disabled' });
    console.log('Guestbook writing area', width, height, await field.boundingBox(), 'submit', await submit.boundingBox());
  }
  await player2.setViewportSize({ width: 390, height: 680 });
  // Some embedded keyboards shrink only visualViewport; the layout viewport stays 680px high.
  await player2.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, 'height', { configurable: true, value: 340 });
    viewport.dispatchEvent(new Event('resize'));
  });
  await expect.poll(async () => { const b = await submit.boundingBox(); return b && b.y + b.height; }).toBeLessThanOrEqual(340);
  await expect.poll(async () => (await field.boundingBox())!.height).toBeGreaterThan(120);
  await player2.evaluate(() => {
    Reflect.deleteProperty(window.visualViewport!, 'height');
    window.visualViewport!.dispatchEvent(new Event('resize'));
  });
  await player2.keyboard.press('Escape');
  await expect(start).toBeFocused();
  await start.tap();
  await expect(field).toHaveValue(note);
  await submit.tap();
  await expect(summary.getByRole('status')).toContainText('You signed the guestbook.');
  await summary.getByTestId('shop-district-open').tap();
  const book = player2.getByRole('dialog', { name: 'Guestbook' });
  await expect(book).toContainText('Player 2 stopped by before opening day.');
  await player2.screenshot({ path: 'e2e/shots/guestbook-player-two.png', animations: 'disabled' });
  await book.getByRole('button', { name: 'Close' }).tap();
  await summary.getByRole('button', { name: 'Close' }).tap();
  await player2.getByTestId('tool-build').tap();
  for (const tool of ['tool-land', 'tool-hand']) {
    await player2.getByTestId(tool).tap();
    const point = await player2.evaluate(id => (window as unknown as {
      __engine: { screenPositionOf(id: string): { x: number; y: number } | null };
    }).__engine.screenPositionOf(id), cafe.id);
    expect(point).toBeTruthy();
    await player2.touchscreen.tap(point!.x, point!.y);
    await expect(book).toContainText('Player 2 stopped by before opening day.');
    await book.getByRole('button', { name: 'Close' }).tap();
    await expect(player2.getByTestId(tool)).toHaveAttribute('aria-selected', 'true');
  }
  await page.bringToFront();
  await openGame(page, query);
  await focus(page);
  await page.getByTestId('shop-district-open').click();
  await expect(page.getByTestId('parcel-guestbook')).toContainText('Player 2 stopped by before opening day.');
  await expect(page.getByTestId('parcel-guestbook')).toContainText('u/' + owner + '_player2');
  await player2.close();
});

test('neighbors visit an unlisted plot, sign its public guestbook and privately discuss a price', async ({ page }) => {
  const post = 'social-' + Date.now();
  const owner = 'harbor' + Date.now().toString(36).slice(-4);
  const guest = 'fern' + Date.now().toString(36).slice(-4);
  const headers = { 'x-dev-post': post, 'x-dev-user': owner };
  const { island } = await (await page.request.get('/api/init', { headers })).json();
  let claimId = '';
  for (let x = 2; x < island.grid.w - 2 && !claimId; x++) {
    const result = await page.request.post('/api/land/buy', { headers, data: {
      revision: island.revision, x0: x, y0: 3, w: 2, d: 2, expectedPrice: 0,
    } });
    if (result.ok()) claimId = (await result.json()).island.claims[0].id;
  }
  expect(claimId).not.toBe('');
  const open = async (user: string, tab: 'mail' | 'land') => {
    await openGame(page, `land=1&post=${post}&user=${user}&quality=low`);
    if (tab === 'mail') {
      await expect(page.getByTestId('tool-mail')).toContainText('1');
      await page.getByTestId('tool-mail').click();
      await expect(page.getByTestId('market')).toHaveCount(0);
      return;
    }
    await page.getByTestId('tool-market').click();
    await expect(page.getByRole('tab', { name: 'Mail' })).toHaveCount(0);
    await page.getByTestId('market-tab-land').click();
    await page.getByTestId('parcel-' + claimId).getByTestId('parcel-visit').click();
  };
  await open(owner, 'land');
  await page.getByRole('button', { name: 'Write an introduction' }).click();
  await page.getByRole('textbox', { name: 'From the owner' }).fill('Fresh coffee by the harbor every morning.');
  await page.getByRole('button', { name: 'Save introduction' }).click();
  await expect(page.getByTestId('parcel-guestbook')).toContainText('Introduction saved.');
  await open(guest, 'land');
  const book = page.getByTestId('parcel-guestbook');
  await expect(book).toContainText('Fresh coffee by the harbor');
  await book.getByRole('button', { name: 'Write in the guestbook' }).click();
  const plotWriter = page.getByRole('dialog', { name: 'Write in the guestbook' });
  await plotWriter.getByRole('textbox', { name: 'Your public note' }).fill('Loved the coffee and the sea view!');
  await plotWriter.getByRole('button', { name: 'Sign the guestbook' }).click();
  await expect(book).toContainText('Loved the coffee and the sea view!');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('market').screenshot({ path: 'e2e/shots/parcel-guestbook.png' });
  await book.getByRole('button', { name: 'Message u/' + owner }).click();
  await page.getByRole('textbox', { name: 'Private message' }).fill('Would you sell this plot for 1,200 Coins?');
  await page.getByRole('button', { name: 'Send privately' }).click();
  await expect(page.getByTestId('mail-conversation')).toContainText('Message sent.');
  // The owner sees a letter waiting over the plot it is about, before opening anything.
  await openGame(page, `land=1&post=${post}&user=${owner}&quality=low`);
  await expect(page.getByTestId('mail-flag')).toBeVisible();
  await expect(page.getByTestId('mail-flag')).toContainText('1');
  await page.screenshot({ path: 'e2e/shots/77-mail-flag.png' });
  await open(owner, 'mail');
  await page.getByTestId('parcel-mailbox').getByRole('button', { name: new RegExp(guest) }).click();
  await expect(page.getByTestId('mail-conversation')).toContainText('1,200 Coins');
  await expect(page.getByTestId('tool-mail').locator('b')).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Private message' }).fill('I could list it tomorrow. Thanks for visiting.');
  await page.getByRole('button', { name: 'Send privately' }).click();
  await expect(page.getByTestId('mail-conversation')).toContainText('Message sent.');
  await open(guest, 'mail');
  await page.getByTestId('parcel-mailbox').getByRole('button', { name: new RegExp(owner) }).click();
  await expect(page.getByTestId('mail-conversation')).toContainText('I could list it tomorrow.');
  await page.getByTestId('mailbox').screenshot({ path: 'e2e/shots/parcel-correspondence.png' });
  await open('thirdparty', 'land');
  await expect(book).toContainText('Loved the coffee');
  await expect(book).not.toContainText('1,200 Coins');
  await page.getByTestId('market-close').click();
  await page.getByTestId('tool-mail').click();
  await expect(page.getByTestId('parcel-mailbox')).toContainText('Your conversations about island properties appear here.');
});

test('a cafe owner can host a guestbook and receive messages on common land', async ({ page }) => {
  const post = 'cafe-book-' + Date.now();
  const owner = 'seaside' + Date.now().toString(36).slice(-3);
  const guest = 'coffee' + Date.now().toString(36).slice(-3);
  const headers = { 'x-dev-post': post, 'x-dev-user': owner, 'x-dev-open-land': '1' };
  const cafe = await buildOwnedBuilding(page, headers, 'builtin:cafe');
  const setup = await (await page.request.get('/api/init', { headers })).json() as { island: IslandDTO };
  expect(setup.island.claims ?? []).toEqual([]);
  expect((await page.request.post('/api/business/validate', { headers, data: { objectId: cafe.id, description: 'coffee and cake' } })).status()).toBe(200);
  await page.setViewportSize({ width: 1280, height: 800 });
  const visit = async (user: string) => {
    await openGame(page, `land=1&post=${post}&user=${user}&quality=low`);
    const position = await page.evaluate(id => {
      const engine = (window as unknown as { __engine: { screenPositionOf: (id: string) => { x: number; y: number } | null } }).__engine;
      return engine.screenPositionOf(id);
    }, cafe.id);
    expect(position).toBeTruthy();
    await page.mouse.click(position!.x, position!.y);
    await page.getByTestId('shop-district-open').click();
  };
  await visit(owner);
  await page.getByRole('button', { name: 'Write an introduction' }).click();
  await page.getByRole('textbox', { name: 'From the owner' }).fill('Try today’s house blend.');
  await page.getByRole('button', { name: 'Save introduction' }).click();
  await expect(page.getByTestId('parcel-guestbook')).toContainText('Introduction saved.');
  await visit(guest);
  await expect(page.getByTestId('parcel-guestbook')).toContainText('Try today’s house blend.');
  await page.getByTestId('parcel-guestbook').getByRole('button', { name: 'Write in the guestbook' }).click();
  await page.getByRole('textbox', { name: 'Your public note' }).fill('See you at the cafe!');
  await page.getByRole('button', { name: 'Sign the guestbook' }).click();
  await expect(page.getByTestId('parcel-guestbook')).toContainText('You signed the guestbook.');
  await page.getByRole('button', { name: 'Message u/' + owner }).click();
  await page.getByRole('textbox', { name: 'Private message' }).fill('Can we talk about the cafe?');
  await page.getByRole('button', { name: 'Send privately' }).click();
  await expect(page.getByTestId('mail-conversation')).toContainText('Message sent.');
});
