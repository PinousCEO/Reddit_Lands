import { expect, test, type Locator, type Page } from '@playwright/test';
import type { InitResponse, IslandDTO, StudioJobDTO } from '../src/shared/api/contracts';
import { getBuiltinAsset } from '../src/shared/assets/catalog';
import { findOpenSpot, finishedDesign, makeDesign, openGame, openWorkshop, orderDesign, placeOwnedDesign, setWorkshopSize, tapGround, waitFrames } from './helpers';
import { buildOwnedBuilding, clickBuilding } from './ownedBuilding';

/**
 * Studio (the workshop: set the size on the mat -> describe -> it is made and kept in the player's designs ->
 * placed with the normal place tool) and the marketplace, through the real UI. The standalone dev server has a
 * single user, so buying from another player is covered by the server unit tests (market.test.ts).
 */

const open = async (page: Page, post: string, user?: string): Promise<string[]> => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors = await openGame(page, `adaptive=0&quality=medium&post=${post}${user ? `&user=${user}` : ''}`);
  await waitFrames(page, 10);
  return errors;
};

const num = async (page: Page, id: string): Promise<number> => Number((await page.getByTestId(id).innerText()).replace(/[^0-9]/g, ''));

/** Check that the real model painted opaque pixels into its transparent display canvas. */
async function expectLiveModel(slot: Locator) {
  await expect(slot.locator('img')).toHaveCount(0);
  await expect.poll(() => slot.evaluate(el => {
    const canvas = el.querySelector<HTMLCanvasElement>('.market-model-canvas[data-painted]');
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return false;
    const { width: w, height: h } = canvas;
    const pixels = ctx.getImageData(0, 0, w, h).data;
    let covered = 0;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 127) covered++;
    return covered > w * h * .01;
  })).toBe(true);
}
const islandOf = async (page: Page, post: string): Promise<IslandDTO> => (await (await page.request.get('/api/init', { headers: { 'x-dev-post': post } })).json()).island;

/** Takes the finished piece from the workshop's turntable and places it on open ground. The draft is left unsaved. */
const placeFromWorkshop = async (page: Page, island: IslandDTO, design: { id: string; footprint: [number, number] }) => {
  await page.getByTestId('workshop-place').click();
  await expect(page.getByTestId('workshop')).toHaveCount(0);
  await expect(page.getByTestId('editor')).toBeVisible();
  const spot = findOpenSpot(island, design.footprint[0], design.footprint[1]);
  return { spot, placed: await placeOwnedDesign(page, design.id, spot) };
};

test('the purse shows Coins and Gold and opens the market', async ({ page }) => {
  await open(page, `mk-purse-${Date.now()}`);
  await expect(page.getByTestId('purse-coins')).toHaveText(/\d+/);
  await expect(page.getByTestId('purse-gold')).toHaveText(/\d+/);
  await page.getByTestId('purse').click();
  await expect(page.getByTestId('market')).toBeVisible();
  await page.getByTestId('market-close').click();
  await expect(page.getByTestId('market')).toHaveCount(0);
});

test('a workshop order never traps the player: its notice follows them while they browse and inspect another model', async ({ page }) => {
  const post = 'queue-' + Date.now();
  const artist = 'queue' + Date.now().toString(36);
  await open(page, post, artist);
  const island = await islandOf(page, post);
  let queued: StudioJobDTO | undefined;
  let working = true;
  let acknowledge!: () => void;
  const waiting = new Promise<void>(resolve => { acknowledge = resolve; });
  await page.route('**/api/assets/jobs', async route => {
    if (route.request().method() !== 'POST') {
      if (working && queued) return route.fulfill({ json: { job: queued } });
      return route.continue();
    }
    const response = await route.fetch();
    queued = (await response.json()).job;
    await waiting;
    await route.fulfill({ response });
  });
  await page.route('**/api/assets/jobs/*', route => working && queued
    ? route.fulfill({ json: { job: queued } }) : route.continue());
  await openWorkshop(page, 'market');
  await orderDesign(page, 'A fountain with a bronze fish');
  try {
    // Even a slow acceptance cannot trap the player inside the workshop.
    await expect(page.getByTestId('workshop-working')).toContainText('A fountain with a bronze fish');
    await page.getByTestId('workshop-close').click();
    await expect(page.getByTestId('workshop')).toHaveCount(0);
    await expect(page.getByTestId('editor')).toHaveCount(0);
    await page.getByTestId('tool-market').click();
    await expect(page.getByTestId('market')).toBeVisible();
  } finally { acknowledge(); }
  await page.getByTestId('market-close').click();
  const chip = page.getByTestId('studio-chip');
  await expect(chip).toHaveAttribute('data-stage', 'queued');
  await expect(chip.getByRole('progressbar')).toBeVisible();
  // The order was made for the player, not for a place on the island: it carries the mat's size and no lot.
  expect(queued?.site).toBeUndefined();
  expect(queued?.prompt).toBe('A fountain with a bronze fish');
  await page.mouse.move(640, 420);
  await page.mouse.wheel(0, -135);
  await waitFrames(page, 20);
  await expect(chip).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: 'e2e/shots/workshop-on-island.png' });
  await page.setViewportSize({ width: 390, height: 740 });
  await expect(chip.getByRole('progressbar')).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: 'e2e/shots/workshop-on-island-phone.png' });
  // Meanwhile the player looks at a building.
  const cafe = island.objects.find(o => o.assetId === 'builtin:cafe')!;
  await page.evaluate(id => {
    (window as unknown as { __engine: { focusObject(id: string): void } }).__engine.focusObject(id);
  }, cafe.id);
  await waitFrames(page, 75);
  await clickBuilding(page, cafe.id);
  await expect(page.getByTestId('building-summary')).toBeVisible();

  // A fresh client asks for its own receipt, and the notice opens the workshop with the order on the turntable.
  await open(page, post, artist);
  await expect(chip.getByRole('progressbar')).toBeVisible();
  await page.getByTestId('studio-chip-open').click();
  await expect(page.getByTestId('workshop-working')).toContainText('A fountain with a bronze fish');
  await page.getByTestId('workshop-close').click();
  await page.getByTestId('tool-market').click();
  await page.locator('.stall-model').first().click();
  const model = page.locator('dialog.model-viewer[open]');
  await expect(model.locator('canvas')).toBeVisible();
  const nameBefore = await model.locator('h3').innerText();
  working = false;
  await expect.poll(() => page.evaluate(() => (window as unknown as {
    __game: { getState(): { studioJob?: { status: string } } }
  }).__game.getState().studioJob?.status)).toBe('ready');
  // The finished piece does not take over the model the player is looking at.
  await expect(model.locator('h3')).toHaveText(nameBefore);
  await expect(model.getByTestId('studio-chip')).toHaveCount(0);
  await model.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByTestId('market-close').click();
  await expect(chip).toHaveAttribute('data-stage', 'ready');
  const headers = { 'x-dev-user': artist, 'x-dev-post': post };
  const state: InitResponse = await (await page.request.get('/api/init', { headers })).json();
  expect(state.owned).toHaveLength(1);
  const design = state.assets.find(asset => asset.id === state.owned[0])!;
  await expect(chip).toContainText(design.name);
  expect(state.island.objects.some(o => o.assetId === design.id)).toBe(false);
  // Tapping the notice hands the piece to the place tool; the player picks the spot and saves.
  await page.getByTestId('studio-chip-place').click();
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect(chip).toHaveCount(0);
  await placeOwnedDesign(page, design.id, findOpenSpot(state.island, design.footprint[0], design.footprint[1]));
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('saved')).toBeVisible();
  const after: InitResponse = await (await page.request.get('/api/init', { headers })).json();
  expect(after.island.objects.filter(o => o.assetId === design.id && o.owner === state.viewer.userId)).toHaveLength(1);
  expect(after.wallet?.balance).toBe(state.wallet?.balance);
});

test('the workshop shows the visual review phases from the receipt and leaves template results unmarked', async ({ page }) => {
  const post = 'review-' + Date.now();
  await open(page, post, 'review' + Date.now().toString(36));
  const phases = ['reviewing', 'revising'];
  await page.route('**/api/assets/jobs/*', async route => {
    const phase = phases.shift();
    if (!phase) return route.continue();
    const response = await route.fetch();
    const { job } = await response.json();
    await route.fulfill({ json: { job: { id: job.id, prompt: job.prompt, createdAt: job.createdAt, site: job.site, status: 'generating', phase } } });
  });
  await openWorkshop(page);
  await orderDesign(page, 'A small stone fountain');
  const bench = page.getByTestId('workshop-working');
  await expect(bench).toHaveAttribute('data-stage', 'reviewing');
  await expect(bench.getByRole('progressbar')).toHaveAttribute('aria-valuetext', 'Checking');
  await expect(bench).toHaveAttribute('data-stage', 'revising');
  await expect(bench.getByRole('progressbar')).toHaveAttribute('aria-valuetext', 'Refining');
  const ready = page.getByTestId('workshop-ready');
  await expect(ready).toBeVisible();
  // A template result was not checked by the AI and does not say it was.
  const design = await finishedDesign(page, 'A small stone fountain');
  expect(design.visualReview).toBeUndefined();
  await expect(ready).not.toContainText('AI checked');
});

test('the workshop recovers a missing receipt and delivers the design, also to a fresh client', async ({ page }) => {
  const post = 'studio-receipt-' + Date.now();
  const artist = 'receipt' + Date.now().toString(36);
  await open(page, post, artist);
  // A response can briefly disappear on a connection change while the server finishes the order.
  await page.route('**/api/assets/jobs/*', route => route.fulfill({ status: 404, json: {} }), { times: 1 });
  await openWorkshop(page);
  await orderDesign(page, 'A bronze fountain');
  await expect(page.getByTestId('workshop-working')).toHaveAttribute('data-stage', 'reconnecting');
  // The receipt is found again and the finished piece comes to the turntable.
  await expect(page.getByTestId('workshop-ready')).toBeVisible({ timeout: 30_000 });
  const design = await finishedDesign(page, 'A bronze fountain');
  const headers = { 'x-dev-user': artist, 'x-dev-post': post };
  const state: InitResponse = await (await page.request.get('/api/init', { headers })).json();
  expect(state.owned).toEqual([design.id]);
  expect(state.island.objects.some(o => o.assetId === design.id)).toBe(false);
  // Closed without placing it, the piece waits in the corner, also after a reload.
  await page.getByTestId('workshop-close').click();
  await open(page, post, artist);
  await expect(page.getByTestId('studio-chip')).toHaveAttribute('data-stage', 'ready');
  await page.getByTestId('studio-chip-place').click();
  await placeOwnedDesign(page, design.id, findOpenSpot(state.island, design.footprint[0], design.footprint[1]));
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('saved')).toBeVisible();
  const after: InitResponse = await (await page.request.get('/api/init', { headers })).json();
  expect(after.island.objects.filter(o => o.assetId === design.id && o.owner === state.viewer.userId)).toHaveLength(1);
});

test('Studio: describe a landmark in the workshop, place it on the island, then sell the design', async ({ page }) => {
  const post = `mk-flow-${Date.now()}`;
  const errors = await open(page, post);
  const island = await islandOf(page, post);
  const goldBefore = await num(page, 'purse-gold');
  const coinsBefore = await num(page, 'purse-coins');
  test.skip(goldBefore < 50, 'the shared dev user has spent its sandbox Gold in this server session');

  // Market -> Create is an invitation into the Studio workshop, a room of its own over the island.
  await page.getByTestId('tool-market').click();
  await page.getByTestId('market-tab-create').click();
  await expect(page.getByTestId('create-intro')).toBeVisible();
  await page.screenshot({ path: 'e2e/shots/21-studio-intro.png' });
  await page.getByTestId('choose-lot').click();
  await expect(page.getByTestId('market')).toHaveCount(0);
  await expect(page.getByTestId('workshop')).toBeVisible();
  // Nothing is being built: the workshop was opened from the island, so there is no draft to keep safe.
  await expect(page.getByTestId('editor')).toHaveCount(0);
  await expect(page.getByTestId('workshop-draft-safe')).toHaveCount(0);
  await page.screenshot({ path: 'e2e/shots/22-studio-pick.png' });

  // The mat starts at 2 × 2. A drag from its corner sets a size; the arrow keys change it a tile at a time.
  await expect(page.getByTestId('workshop-size')).toHaveText('2 × 2 tiles');
  await setWorkshopSize(page, 4, 3, 'drag');
  await expect(page.getByTestId('workshop-mat')).toHaveAttribute('aria-valuetext', '4 × 3 tiles');
  await setWorkshopSize(page, 2, 2);
  await page.getByTestId('create-prompt').fill('a golden dragon statue');
  await waitFrames(page, 20);
  await page.screenshot({ path: 'e2e/shots/23-studio-form.png' });
  const { daily: dailyDesign } = await orderDesign(page, 'a golden dragon statue');
  const design = await finishedDesign(page, 'a golden dragon statue');

  // Made in the workshop: its name, its size and what it was judged to be, from the words alone.
  const ready = page.getByTestId('workshop-ready');
  await expect(page.getByTestId('workshop-name')).toHaveText(/Golden Dragon/i);
  await expect(ready).toContainText('2 × 2 · Landmark');
  expect(design.category).toBe('landmark');
  await expect(ready.locator('img, canvas').first()).toBeVisible();
  await waitFrames(page, 40);
  await page.screenshot({ path: 'e2e/shots/24-studio-done.png' });

  // Placed with the normal place tool: the player's own creation costs no Coins to place.
  const { spot } = await placeFromWorkshop(page, island, design);
  await expect(page.getByTestId('edit-cost')).toHaveText('No cost yet');
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);
  // A clear word that it went through.
  await expect(page.getByTestId('saved')).toHaveText('Saved');
  const after = await (await page.request.get('/api/init', { headers: { 'x-dev-post': post } })).json();
  const placed = after.island.objects.find((o: { assetId: string }) => o.assetId === design.id);
  expect(placed).toBeTruthy();
  // Exactly where the player put it: a 2x2 footprint whose min corner is the tapped spot.
  expect(placed.x).toBe(spot.x + 1);
  expect(placed.z).toBe(spot.y + 1);
  expect(after.assets.find((a: { id: string }) => a.id === placed.assetId).footprint).toEqual([2, 2]);
  expect(after.wallet.balance).toBe(coinsBefore);
  // A 2 x 2 design costs 10 Gold, whatever it is.
  expect(after.gold.balance).toBe(goldBefore - (dailyDesign ? 0 : 10));

  // The design is in My designs and can be listed for sale.
  await page.getByTestId('tool-market').click();
  await page.getByTestId('market-tab-mine').click();
  // The newest design is first on the shelf, whole: a model, its ticket and its buttons inside the stall.
  const mine = page.locator('[data-testid^="mine-gen:"]').first();
  await expect(mine).toContainText(/Golden Dragon/i);
  const assetId = ((await mine.getAttribute('data-testid')) ?? '').replace('mine-', '');
  expect(assetId).toBe(design.id);
  await expectLiveModel(mine.locator('.stall-model'));
  await expect(mine.getByTestId(`place-${assetId}`)).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: 'e2e/shots/market-my-designs.png' });
  // Selling is paperwork: it opens from the ticket.
  await page.getByTestId(`manage-${assetId}`).click();
  await page.getByTestId(`price-${assetId}`).fill('150');
  await page.getByTestId(`sell-${assetId}`).click();
  await expect(page.getByTestId(`unlist-${assetId}`)).toBeVisible();
  await page.getByTestId('manage-close').click();
  await page.getByTestId('market-tab-browse').click();
  const listing = page.getByTestId(`listing-${assetId}`);
  await expect(listing).toContainText('Your listing');
  await expect(listing.locator('.stall-model')).toHaveAttribute('data-market-model', assetId);
  await expectLiveModel(listing.locator('.stall-model'));
  await page.getByTestId('market-filter-nature').click();
  await expect(listing).toHaveCount(0);
  await page.getByTestId('market-filter-landmark').click();
  await expect(listing).toBeVisible();
  expect(errors).toEqual([]);
});

test('a carved wooden gladius pendant ordered on a 5 × 1 mat is made, placed and saved as a 1 × 1 ornament', async ({ page }) => {
  const post = 'pendant-island';
  const artist = 'carver' + Date.now().toString(36);
  const prompt = '목재 글라디우스 장신구';
  await open(page, post, artist);
  const island = await islandOf(page, post);
  const goldBefore = await num(page, 'purse-gold');
  await openWorkshop(page);
  await setWorkshopSize(page, 5, 1);
  await page.getByTestId('create-prompt').fill(prompt);
  // Something worn is made 1 × 1 whatever the mat says, and so it is priced and offered as the daily free design.
  await expect(page.getByTestId('workshop-fitted')).toHaveText('Fits within 1×1 tiles.');
  const design = await makeDesign(page, prompt, [5, 1]);
  expect(design.daily).toBe(true);
  expect(design.category).toBe('decor');
  await expect(page.getByTestId('workshop-ready')).toContainText('1 × 1 · Decoration');
  // The finished model floats on the turntable without end, so it never holds still for the stability check.
  await page.getByTestId('workshop-ready').getByRole('button', { name: design.name }).click({ force: true });
  const viewer = page.locator('dialog.model-viewer[open]');
  await expect(viewer.locator('canvas')).toBeVisible();
  await expect(viewer).toContainText(prompt);
  await expect(viewer).toContainText('1 × 1 · free to place');
  await viewer.locator('.model-panel').screenshot({ path: 'e2e/shots/studio-carved-pendant.png' });
  await viewer.getByRole('button', { name: 'Close', exact: true }).click();
  await placeFromWorkshop(page, island, design);
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('saved')).toHaveText('Saved');
  const response = await page.request.get('/api/init', { headers: { 'x-dev-user': artist, 'x-dev-post': post } });
  const state: InitResponse = await response.json();
  expect(state.gold?.balance).toBe(goldBefore);
  const saved = state.assets.find(a => a.creatorId === state.viewer.userId && a.prompt === prompt);
  expect(saved).toMatchObject({ category: 'decor', footprint: [1, 1] });
  expect(saved?.recipe?.parts.length).toBeGreaterThan(0);
  expect(saved?.blueprint).toBeUndefined();
  expect(state.island.objects.some(o => o.assetId === saved!.id && o.owner === state.viewer.userId)).toBe(true);
});

test('the workshop mat goes past five tiles and a large building is made and placed on all of it', async ({ page }) => {
  const post = `mk-large-${Date.now()}`;
  const artist = 'grand' + Date.now().toString(36);
  const prompt = '대형 오션뷰 카페';
  const errors = await open(page, post, artist);
  const island = await islandOf(page, post);
  await openWorkshop(page);
  // The mat is 12 × 12 tiles and stops there.
  await setWorkshopSize(page, 12, 12);
  await page.getByTestId('workshop-mat').press('ArrowRight');
  await page.getByTestId('workshop-mat').press('ArrowDown');
  await expect(page.getByTestId('workshop-size')).toHaveText('12 × 12 tiles');
  // The starter island is small: take the longest clear run of grass it has.
  let size: [number, number] | undefined;
  let spot: { x: number; y: number } | undefined;
  for (const candidate of [[9, 6], [8, 6], [7, 5], [7, 4], [6, 4], [6, 3], [6, 2], [6, 1]] as [number, number][]) {
    try { spot = findOpenSpot(island, ...candidate); size = candidate; break; } catch { /* a smaller one */ }
  }
  if (!size || !spot) throw new Error('no open ground longer than five tiles on this island');
  const [w, d] = size;
  await setWorkshopSize(page, w, d);
  await page.getByTestId('create-prompt').fill(prompt);
  await expect(page.getByTestId('workshop-fitted')).toHaveCount(0);
  const design = await makeDesign(page, prompt, size, 60_000);
  expect(design.category).toBe('building');
  await expect(page.getByTestId('workshop-ready')).toContainText(`${w} × ${d} · Building`);
  await page.getByTestId('workshop-place').click();
  await placeOwnedDesign(page, design.id, spot);
  await waitFrames(page, 40);
  await page.screenshot({ path: 'e2e/shots/studio-large-building.png' });
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('saved')).toHaveText('Saved');
  const state: InitResponse = await (await page.request.get('/api/init', { headers: { 'x-dev-user': artist, 'x-dev-post': post } })).json();
  const saved = state.assets.find(a => a.creatorId === state.viewer.userId && a.prompt === prompt);
  expect(saved).toMatchObject({ category: 'building', footprint: size });
  console.log('large Studio design', size.join('x'));
  const standing = state.island.objects.find(o => o.assetId === saved!.id && o.owner === state.viewer.userId);
  expect(standing).toMatchObject({ x: spot.x + w / 2, z: spot.y + d / 2 });
  expect(errors).toEqual([]);
});

test('orders placed while the Studio is busy wait in the workshop line and are made one after another', async ({ page }) => {
  const post = `mk-queue-${Date.now()}`;
  const artist = 'queue' + Date.now().toString(36);
  const errors = await open(page, post, artist);
  // Every order that reaches the server, in the order it got there.
  const sent: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/assets/jobs') sent.push(request.postDataJSON().prompt);
  });
  // Hold the first design on the bench until the test lets it finish.
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/assets/jobs/*', async route => { await held; await route.continue(); });
  const goldBefore = await num(page, 'purse-gold');
  await openWorkshop(page);
  await setWorkshopSize(page, 1, 1);
  const first = await orderDesign(page, 'a stone well');
  await expect(page.getByTestId('workshop-working')).toContainText('a stone well');

  // The Studio is busy, and the workshop still takes orders: they join the line, paid in Gold (1 × 1 costs 5).
  await expect(page.getByTestId('create-go')).toContainText('Add to the queue');
  await page.getByTestId('create-prompt').fill('a wooden bench');
  await expect(page.getByTestId('create-go')).not.toContainText('Daily free design');
  await expect(page.getByTestId('create-go')).toContainText('5');
  await orderDesign(page, 'a wooden bench');
  const line = page.getByTestId('workshop-queued');
  await expect(line).toHaveCount(1);
  await orderDesign(page, 'a street lamp');
  await expect(line).toHaveCount(2);
  await expect(line.nth(0)).toContainText('1a wooden bench');
  await expect(line.nth(1)).toContainText('2a street lamp');
  // The Gold promised to the orders on the way is set aside, so it is not spent twice.
  const promised = (first.daily ? 0 : 5) + 5 + 5;
  await expect(page.getByTestId('workshop-reserved')).toHaveText(`${promised} kept for orders on the way`);
  await waitFrames(page, 20);
  await page.screenshot({ path: 'e2e/shots/studio-queue.png' });
  // Outside the workshop the corner notice says how many are waiting; the editor is still there.
  await page.getByTestId('workshop-close').click();
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect(page.getByTestId('studio-chip')).toContainText('+2 waiting');
  await page.getByTestId('studio-chip-open').click();
  // One waiting order is taken back.
  await line.nth(1).getByRole('button', { name: 'Cancel this waiting order' }).click();
  await expect(line).toHaveCount(1);
  await expect(page.getByTestId('workshop-reserved')).toHaveText(`${promised - 5} kept for orders on the way`);
  // Nothing waiting has gone to the server yet.
  expect(sent).toEqual(['a stone well']);

  release();
  // The first finishes; then the second goes on the bench without being asked for again.
  await expect(line).toHaveCount(0, { timeout: 30_000 });
  const bench = await finishedDesign(page, 'a wooden bench');
  const well = await finishedDesign(page, 'a stone well');
  expect(sent).toEqual(['a stone well', 'a wooden bench']);
  await expect(page.getByTestId('workshop-name')).toHaveText(bench.name);
  // The first piece waits beside the turntable to be placed.
  await expect(page.getByTestId('workshop-line-place')).toHaveCount(1);
  await expect(page.getByTestId('workshop-line-place')).toContainText(well.name);
  const state: InitResponse = await (await page.request.get('/api/init', { headers: { 'x-dev-user': artist, 'x-dev-post': post } })).json();
  const made = state.assets.filter(a => a.creatorId === state.viewer.userId).map(a => a.prompt);
  expect(made.sort()).toEqual(['a stone well', 'a wooden bench']);
  // Only what was made was paid for: the taken-back lamp cost nothing.
  expect(state.gold?.balance).toBe(goldBefore - promised + 5);
  expect(errors).toEqual([]);
});

test('Studio from Build: the words decide land or sea, and a boat is placed only on the sea', async ({ page }) => {
  const post = `mk-build-${Date.now()}`;
  const errors = await open(page, post, `boat_${Date.now() % 100000000}`);
  const island = await islandOf(page, post);
  await openWorkshop(page);
  // Opened from Build, the workshop says the draft underneath is safe.
  await expect(page.getByTestId('workshop-draft-safe')).toBeVisible();

  // Nobody picks a kind: the Studio says what it is follows from the description (here, in template mode).
  await expect(page.getByTestId('mock-note')).toBeVisible();
  await expect(page.locator('[data-testid^="kind-"]')).toHaveCount(0);
  const mat = page.getByTestId('workshop-mat');
  const workshop = page.getByTestId('workshop');
  await page.getByTestId('create-prompt').fill('a boat alongside the cruise terminal');
  await expect(mat).toHaveClass(/ws-mat--water/);
  await expect(workshop).toContainText('Floats on water');
  await page.getByTestId('create-prompt').fill('a bakery');
  await expect(mat).not.toHaveClass(/ws-mat--water/);
  await expect(workshop).toContainText('Stands on land.');
  // Any size up to the mat: arrow keys step it.
  await setWorkshopSize(page, 3, 3);
  await setWorkshopSize(page, 2, 2);

  const gold = Number((await page.locator('.studio__purse span').first().innerText()).replace(/[^0-9]/g, ''));
  test.skip(gold < 15, 'this player has spent its sandbox Gold');
  const boat = await makeDesign(page, 'a boat alongside the cruise terminal');
  expect(boat.onWater).toBe(true);
  await page.getByTestId('workshop-place').click();
  // On grass it is refused...
  const grass = findOpenSpot(island, 2, 2);
  await tapGround(page, { x0: grass.x, y0: grass.y, w: 2, d: 2 });
  await expect(page.getByTestId('edit-undo')).toBeDisabled();
  // ...on the sea it floats.
  const sea = findOpenSpot(island, 2, 2, { sea: true });
  await placeOwnedDesign(page, boat.id, sea);

  // A land design stays on land.
  const tree = await makeDesign(page, 'pink blossom tree', [1, 1]);
  await expect(page.getByTestId('workshop-name')).toHaveText(/Pink Blossom/i);
  await page.getByTestId('workshop-place').click();
  const count = () => page.evaluate(() => (window as unknown as { __game: { getState(): { edit: { state: { objects: unknown[] } } } } }).__game.getState().edit.state.objects.length);
  const before = await count();
  const water = findOpenSpot(island, 1, 1, { sea: true, avoid: [{ x0: sea.x, y0: sea.y, w: 2, d: 2 }] });
  await tapGround(page, { x0: water.x, y0: water.y, w: 1, d: 1 });
  await waitFrames(page, 5);
  expect(await count()).toBe(before);
  const land = findOpenSpot(island, 1, 1);
  await placeOwnedDesign(page, tree.id, land);
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('saved')).toBeVisible();
  const after = await islandOf(page, post);
  expect(after.objects.find(o => o.assetId === boat.id)).toMatchObject({ x: sea.x + 1, z: sea.y + 1 });
  expect(after.objects.find(o => o.assetId === tree.id)).toMatchObject({ x: land.x + 0.5, z: land.y + 0.5 });
  expect(errors).toEqual([]);
});

test('ordering in the workshop leaves the unsaved draft as it was, and the draft comes back after a reload', async ({ page }) => {
  const post = `mk-draft-${Date.now()}`;
  const user = `d${Date.now() % 100000000}`;
  const errors = await open(page, post, user);
  const island = await islandOf(page, post);
  type Draft = { getState(): { edit: { state: { objects: { assetId: string; x: number; z: number }[] } } | null } };
  const draftHas = (assetId: string, x: number, z: number) => page.evaluate(({ assetId, x, z }) =>
    !!(window as unknown as { __game: Draft }).__game.getState().edit?.state.objects.some(o => o.assetId === assetId && o.x === x && o.z === z), { assetId, x, z });

  // A bench is put down and not saved.
  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-objects').click();
  await page.getByTestId('group-2').click();
  await page.getByTestId('asset-builtin:bench').click();
  const [bw, bd] = getBuiltinAsset('builtin:bench')!.footprint;
  const benchSpot = findOpenSpot(island, bw, bd);
  await tapGround(page, { x0: benchSpot.x, y0: benchSpot.y, w: bw, d: bd });
  const bench = { x: benchSpot.x + bw / 2, z: benchSpot.y + bd / 2 };
  await expect.poll(() => draftHas('builtin:bench', bench.x, bench.z)).toBe(true);

  // The workshop opens over it and says it is safe there; an order changes nothing in the draft.
  await openWorkshop(page);
  await expect(page.getByTestId('workshop-draft-safe')).toBeVisible();
  const lantern = await makeDesign(page, 'A stone lantern', [1, 1]);
  await page.getByTestId('workshop-close').click();
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect(page.getByTestId('edit-undo')).toBeEnabled();
  expect(await draftHas('builtin:bench', bench.x, bench.z)).toBe(true);
  expect((await islandOf(page, post)).objects.some(o => o.assetId === 'builtin:bench' && o.x === bench.x && o.z === bench.z)).toBe(false);

  // A reload: the unsaved bench comes back on the next Build, with a word that it did.
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some(k => k.startsWith('lands:draft:')))).toBe(true);
  await open(page, post, user);
  await expect(page.getByTestId('editor')).toHaveCount(0);
  await page.getByTestId('tool-build').click();
  await expect(page.getByTestId('draft-restored')).toBeVisible();
  expect(await draftHas('builtin:bench', bench.x, bench.z)).toBe(true);
  // The finished lantern is still waiting in the corner; it goes into the same draft.
  await expect(page.getByTestId('studio-chip')).toHaveAttribute('data-stage', 'ready');
  await page.getByTestId('studio-chip-place').click();
  const spot = findOpenSpot(island, 1, 1, { avoid: [{ x0: benchSpot.x, y0: benchSpot.y, w: bw, d: bd }] });
  await placeOwnedDesign(page, lantern.id, spot);
  expect(await draftHas('builtin:bench', bench.x, bench.z)).toBe(true);
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('saved')).toBeVisible();
  const after = await islandOf(page, post);
  expect(after.objects.some(o => o.assetId === 'builtin:bench' && o.x === bench.x && o.z === bench.z && o.owner === `t2_${user}`)).toBe(true);
  expect(after.objects.some(o => o.assetId === lantern.id && o.x === spot.x + 0.5 && o.z === spot.y + 0.5)).toBe(true);
  expect(errors).toEqual([]);
});

test('"Place on the island" from My designs starts build mode from the normal view', async ({ page }) => {
  await open(page, `mk-place-${Date.now()}`);
  await page.getByTestId('tool-market').click();
  await page.getByTestId('market-tab-mine').click();
  const first = page.locator('[data-testid^="place-gen:"]').first();
  test.skip((await first.count()) === 0, 'no designs owned in this server session');
  await first.click();
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect(page.locator('.ed-asset.is-on')).toHaveCount(1);
});

test('a created piece can be selected later and rotated, also after saving', async ({ page }) => {
  const post = `mk-rot-${Date.now()}`;
  // Its own player, so Coins and Gold spent by other tests do not matter.
  const errors = await open(page, post, `r${Date.now() % 100000000}`);
  const island = await islandOf(page, post);
  const design = await makeDesign(page, 'a market cart full of pumpkins');
  await placeFromWorkshop(page, island, design);
  // Escape puts the place tool down: Select is back.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tool-hand')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('obj-rotate')).toHaveCount(0);

  type G = { getState: () => { edit: { state: { objects: { id: string; assetId: string; rot: number; x: number; z: number }[] } } | null; island: { objects: { id: string; assetId: string; rot: number; x: number; z: number }[] } } };
  const mine = (): Promise<{ id: string; rot: number; x: number; z: number } | undefined> =>
    page.evaluate(() => {
      const s = (window as unknown as { __game: G }).__game.getState();
      return (s.edit?.state.objects ?? s.island.objects).filter((o) => !o.assetId.startsWith('builtin:')).pop();
    });
  const tapIt = async (): Promise<void> => {
    const o = await mine();
    if (!o) throw new Error('no created object');
    await waitFrames(page, 60);
    // Tap a point where the piece itself is what is under the pointer (its middle can be thin air, a tree can stand in front).
    const pos = await page.evaluate((id) => {
      const e = (window as unknown as { __engine: { screenPositionOf: (id: string) => { x: number; y: number } | null; pickAt: (x: number, y: number) => { id: string } | null } }).__engine;
      const c = e.screenPositionOf(id);
      if (!c) return null;
      for (let dy = -160; dy <= 80; dy += 8) for (let dx = -80; dx <= 80; dx += 8) if (e.pickAt(c.x + dx, c.y + dy)?.id === id) return { x: c.x + dx, y: c.y + dy };
      return null;
    }, o.id);
    if (!pos) throw new Error('no position');
    await page.mouse.click(pos.x, pos.y);
  };

  // Right after making it: Select, tap, Rotate.
  await tapIt();
  await expect(page.getByTestId('obj-rotate')).toBeVisible();
  const r0 = (await mine())?.rot;
  await page.getByTestId('obj-rotate').click();
  await expect.poll(async () => (await mine())?.rot).not.toBe(r0);

  // Save, come back to Build, and rotate it again.
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);
  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-hand').click();
  await tapIt();
  await expect(page.getByTestId('obj-rotate')).toBeVisible();
  const r1 = (await mine())?.rot;
  await page.getByTestId('obj-rotate').click();
  await expect.poll(async () => (await mine())?.rot).not.toBe(r1);
  expect(errors).toEqual([]);
});

test('create "a souvenir shop" in the Studio and save: it is in business without another word', async ({ page }) => {
  const post = `mk-auto-${Date.now()}`;
  const user = `a${Date.now() % 100000000}`;
  const errors = await open(page, post, user);
  const island = await islandOf(page, post);
  const design = await makeDesign(page, 'a souvenir shop');
  await placeFromWorkshop(page, island, design);
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);

  // The island's books already list it as a business run by this player, with goods on offer.
  const eco = (await (await page.request.get('/api/economy', { headers: { 'x-dev-post': post, 'x-dev-user': user } })).json()) as {
    economy: { places: { objectId: string; operatorName: string | null; licensed: boolean; offers: { name: string; price: number }[] }[] };
  };
  const mine = eco.economy.places.filter((p) => p.operatorName === user && p.licensed);
  expect(mine).toHaveLength(1);
  expect(mine[0].offers.length).toBeGreaterThan(0);
  expect(mine[0].offers[0].price).toBeGreaterThan(0);

  // And on screen: tap it, and the card shows what it sells. Nothing was asked, nothing was paid for fittings.
  await page.getByTestId('tool-ledger').click();
  await page.getByTestId('ledger-close').click();
  await expect(page.getByTestId('stats-businesses')).toContainText('1');
  await waitFrames(page, 60);
  const pos = await page.evaluate((id) => {
    const e = (window as unknown as { __engine: { screenPositionOf: (id: string) => { x: number; y: number } | null; pickAt: (x: number, y: number) => { id: string } | null } }).__engine;
    const c = e.screenPositionOf(id);
    if (!c) return null;
    for (let dy = -80; dy <= 60; dy += 6) for (let dx = -60; dx <= 60; dx += 6) if (e.pickAt(c.x + dx, c.y + dy)?.id === id) return { x: c.x + dx, y: c.y + dy };
    return null;
  }, mine[0].objectId);
  if (!pos) throw new Error('shop not on screen');
  await page.mouse.click(pos.x, pos.y);
  await page.getByTestId('act-info').click();
  await expect(page.getByTestId('card-owner')).toHaveText('You');
  await expect(page.getByTestId('card-offers')).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'e2e/shots/51-auto-business.png' });
  expect(errors).toEqual([]);
});

test('describe "a high school": it is judged a school, brings residents instead of selling, and says so', async ({ page }) => {
  const post = `mk-school-${Date.now()}`;
  const user = `s${Date.now() % 100000000}`;
  const headers = { 'x-dev-post': post, 'x-dev-user': user };
  const errors = await open(page, post, user);
  const island = await islandOf(page, post);
  const residentsBefore = await num(page, 'stats-residents');
  await openWorkshop(page);
  // There is nothing to pick: only words.
  await expect(page.locator('[data-testid^="kind-"]')).toHaveCount(0);
  const design = await makeDesign(page, 'A high school with a clock over the door', [3, 2]);
  expect(design.community).toBe('school');
  const ready = page.getByTestId('workshop-ready');
  await expect(ready).toContainText('3 × 2 · School');
  await expect(ready).toContainText('more residents');
  await waitFrames(page, 40);
  await page.screenshot({ path: 'e2e/shots/74-studio-school.png' });
  await placeFromWorkshop(page, island, design);
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);

  // The books: not a shop, a school, and the island has that many more residents.
  const eco = (await (await page.request.get('/api/economy', { headers })).json()) as {
    economy: { population: number; places: { objectId: string; name: string; licensed: boolean; community: string | null; residents: number; operatorId: string | null }[] };
  };
  const school = eco.economy.places.find((p) => p.community === 'school');
  if (!school) throw new Error('no school in the books');
  expect(school.licensed).toBe(false);
  expect(school.residents).toBeGreaterThan(0);
  expect(eco.economy.population).toBe(residentsBefore + school.residents);

  // On screen: its name over the roof with what it adds, the head count, and the card.
  await page.getByTestId('tool-ledger').click();
  await expect(page.getByTestId(`ledger-row-${school.objectId}`)).toContainText(`+${school.residents} residents`);
  await page.getByTestId('ledger-close').click();
  await expect(page.getByTestId('stats-residents')).toContainText(String(eco.economy.population));
  const tag = page.locator(`.place-tag[data-id="${school.objectId}"]`);
  await expect(tag).toContainText(school.name);
  await expect(tag.getByTestId('place-residents')).toHaveCount(0);
  await waitFrames(page, 60);
  const pos = await page.evaluate((id) => {
    const e = (window as unknown as { __engine: { screenPositionOf: (id: string) => { x: number; y: number } | null; pickAt: (x: number, y: number) => { id: string } | null } }).__engine;
    const c = e.screenPositionOf(id);
    if (!c) return null;
    for (let dy = -80; dy <= 60; dy += 6) for (let dx = -60; dx <= 60; dx += 6) if (e.pickAt(c.x + dx, c.y + dy)?.id === id) return { x: c.x + dx, y: c.y + dy };
    return null;
  }, school.objectId);
  if (!pos) throw new Error('school not on screen');
  await page.mouse.click(pos.x, pos.y);
  // The people it brings are shown as ground too: how far they walk with ease, and the shops inside that.
  await expect(page.getByTestId('reach-effect')).toHaveAttribute('data-role', 'home');
  await expect(page.getByTestId('reach-label').first()).toContainText(`+${school.residents} residents`);
  await page.getByTestId('act-info').click();
  await expect(page.getByTestId('card-community')).toContainText(`${school.residents} more residents`);
  // A school is not a shop: there is no way into a business sheet, and the server refuses a license whatever is written.
  await expect(page.getByTestId('open-business')).toHaveCount(0);
  const sell = await page.request.post('/api/business/validate', { headers: { ...headers, 'Content-Type': 'application/json' }, data: { objectId: school.objectId, description: 'We sell books.' } });
  expect(sell.status()).toBe(403);
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'e2e/shots/75-school-card.png' });

  // A gate asked for at 3 x 1 is a decoration three tiles wide, not a door in the middle.
  const gate = (await (await page.request.post('/api/assets/create', { headers, data: { prompt: 'school gate', footprint: [3, 1] } })).json()) as {
    asset: { category: string; footprint: [number, number]; recipe: { parts: { pos: number[]; size: number[] }[] } };
  };
  expect(gate.asset.category).toBe('decor');
  expect(gate.asset.footprint).toEqual([3, 1]);
  const xs = gate.asset.recipe.parts.flatMap((p) => [p.pos[0] - p.size[0] / 2, p.pos[0] + p.size[0] / 2]);
  expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(2.2);
  expect(errors).toEqual([]);
});

test('a skywalk made as a landmark takes paying visitors by itself; the owner can make entry free', async ({ page }) => {
  const post = `mk-sky-${Date.now()}`;
  const user = `s${Date.now() % 100000000}`;
  const errors = await open(page, post, user);
  const island = await islandOf(page, post);
  const design = await makeDesign(page, 'a glass skywalk', [3, 2]);
  await placeFromWorkshop(page, island, design);
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);

  const headers = { 'x-dev-post': post, 'x-dev-user': user };
  const eco = (await (await page.request.get('/api/economy', { headers })).json()) as { economy: { places: { objectId: string; operatorName: string | null; capacity: number; offers: { name: string; price: number; mode: string }[] }[] } };
  const mine = eco.economy.places.filter((p) => p.operatorName === user);
  expect(mine).toHaveLength(1);
  // Nobody typed anything about tickets: it has an entry offer with a price and room for guests.
  expect(mine[0].offers).toHaveLength(1);
  expect(mine[0].offers[0].mode).toBe('admission');
  expect(mine[0].offers[0].price).toBeGreaterThan(0);
  expect(mine[0].capacity).toBeGreaterThan(0);

  // The owner opens it and slides entry down to free.
  // The game's own books must have caught up with the save first: the sheet opens only for a place the game knows.
  await page.waitForFunction((id) => !!(window as unknown as { __game: { getState: () => { economy: { places: { objectId: string }[] } | null } } }).__game.getState().economy?.places.some(p => p.objectId === id), mine[0].objectId);
  await page.evaluate((id) => (window as unknown as { __game: { getState: () => { openBusiness: (id: string) => void } } }).__game.getState().openBusiness(id), mine[0].objectId);
  await expect(page.getByTestId('biz-mode')).toHaveText('Venue with admission');
  await expect(page.getByTestId('biz-earnings')).toBeVisible();
  const slider = page.getByTestId('price-range-sightseeing');
  expect(await slider.getAttribute('min')).toBe('0');
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'e2e/shots/57-skywalk-entry.png' });
  await slider.fill('0');
  await expect(page.getByTestId('price-value-sightseeing')).toHaveText('Free');
  // Nothing is changed until it is confirmed; then it says so.
  await page.getByTestId('price-set-sightseeing').click();
  await expect(page.getByTestId('price-saved-sightseeing')).toBeVisible();
  const now = (await (await page.request.get('/api/economy', { headers })).json()) as typeof eco;
  expect(now.economy.places.find((p) => p.objectId === mine[0].objectId)?.offers[0].price).toBe(0);
  await page.getByTestId('business-close').click();
  await expect(page.locator(`.place-tag[data-id="${mine[0].objectId}"] em`)).toHaveText('Free entry');
  expect(errors).toEqual([]);
});

test('another player reports a creation: it is covered up for them, with no player text left', async ({ page }) => {
  const post = `mk-report-${Date.now()}`;
  const maker = `m${Date.now() % 100000000}`;
  const errors = await open(page, post, maker);
  const island = await islandOf(page, post);
  const design = await makeDesign(page, 'a tall crystal obelisk');
  await placeFromWorkshop(page, island, design);
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);

  // A second player looks at it and reports it from its card.
  const other = `o${Date.now() % 100000000}`;
  await open(page, post, other);
  const created = (await islandOf(page, post)).objects.find(o => o.owner === `t2_${maker}`);
  expect(created).toBeDefined();
  const pick = async () => {
    await page.evaluate(id => (window as unknown as { __engine: { focusObject(id: string): void } }).__engine.focusObject(id), created!.id);
    await waitFrames(page, 60);
    const pos = await page.evaluate(id => (window as unknown as { __engine: { screenPositionOf(id: string): { x: number; y: number } } }).__engine.screenPositionOf(id), created!.id);
    await page.mouse.click(pos.x, pos.y);
  };
  await pick();
  await expect(page.getByTestId('building-summary')).toBeVisible();
  const shownName = await page.locator('.card__title').innerText();
  expect(shownName).not.toBe('Hidden design');
  await page.getByTestId('report-open').click();
  await page.screenshot({ path: 'e2e/shots/65-report.png' });
  await Promise.all([page.waitForEvent('load'), page.getByTestId('report-offensive').click()]);
  await page.waitForFunction(() => ((window as unknown as { __engine?: { frames: number } }).__engine?.frames ?? 0) > 20);
  await page.getByTestId('island-entry').waitFor({ state: 'hidden' });
  await pick();
  await expect(page.locator('.card__title')).toHaveText('Hidden design');
  await expect(page.getByTestId('card-hidden')).toBeVisible();
  await expect(page.getByTestId('card-report')).toHaveCount(0);
  await waitFrames(page, 30);
  await page.screenshot({ path: 'e2e/shots/66-reported-hidden.png' });
  // Its maker still sees their own work.
  await open(page, post, maker);
  await pick();
  await page.getByTestId('act-info').click();
  await expect(page.locator('.card__title')).toHaveText(shownName);
  expect(errors).toEqual([]);
});

test('grow a business, read the day and the ranking, and use the bank', async ({ page }) => {
  const post = `mk-grow-${Date.now()}`;
  const user = `g${Date.now() % 100000000}`;
  const headers = { 'x-dev-post': post, 'x-dev-user': user, 'x-dev-open-land': '1', 'Content-Type': 'application/json' };
  const cafe = await buildOwnedBuilding(page, headers, 'builtin:cafe');
  expect((await page.request.post('/api/business/validate', { headers, data: { objectId: cafe.id, description: 'coffee and cake' } })).status()).toBe(200);
  const errors = await open(page, post, user);
  const start = await num(page, 'purse-coins');

  // The business sheet: hire one, renovate once.
  await page.evaluate((id) => (window as unknown as { __game: { getState: () => { openBusiness: (id: string) => void } } }).__game.getState().openBusiness(id), cafe.id);
  await expect(page.getByTestId('biz-grow')).toBeVisible();
  await expect(page.getByTestId('grow-level')).toHaveText('Floor 1 of 2');
  await expect(page.getByTestId('grow-fire')).toBeDisabled();
  await page.getByTestId('grow-hire').click();
  await expect(page.getByTestId('grow-staff')).toHaveText('1 / 3');
  // Stock up on coffee: one batch, paid now, cheaper than buying per sale.
  await expect(page.getByTestId('stock-left-drink')).toContainText('Nothing in stock');
  await page.getByTestId('stock-buy-drink').click();
  await expect(page.getByTestId('stock-left-drink')).toContainText('150 in stock');
  await page.getByTestId('biz-grow').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'e2e/shots/67-grow.png' });
  await page.getByTestId('grow-upgrade').click();
  await expect(page.getByTestId('grow-level')).toHaveText('Floor 2 of 2');
  await page.getByTestId('business-close').click();
  // Floor and stock are paid for; a sale landing in the same moment may add a little income.
  await expect.poll(async () => { const left = await num(page, 'purse-coins'); return left >= start - 1560 - 488 && left < start - 1560 - 488 + 150; }).toBe(true);

  // The ledger: what day it is, who leads, and the bank.
  await page.getByTestId('tool-ledger').click();
  await expect(page.getByTestId('ledger-event')).toContainText('Today:');
  await expect(page.getByTestId('ledger-event')).toContainText('Tomorrow:');
  await expect(page.getByTestId('rank-1')).toContainText(`u/${user}`);
  await expect(page.getByTestId('bank-owed')).toHaveText('You owe nothing.');
  await expect(page.getByTestId('bank-repay')).toBeDisabled();
  await page.getByTestId('bank-borrow').click();
  await expect(page.getByTestId('bank-owed')).toContainText('500');
  await page.getByTestId('ledger-bank').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'e2e/shots/68-ledger-bank.png' });
  await page.getByTestId('bank-repay').click();
  await expect(page.getByTestId('bank-owed')).toHaveText('You owe nothing.');
  await page.getByTestId('ledger-close').click();
  // Floor and stock are paid for; a sale landing in the same moment may add a little income.
  await expect.poll(async () => { const left = await num(page, 'purse-coins'); return left >= start - 1560 - 488 && left < start - 1560 - 488 + 150; }).toBe(true);
  expect(errors).toEqual([]);
});

test('add a floor from the button on the building: it goes up a storey, and hired staff stand at the door', async ({ page }) => {
  const post = `mk-floor-${Date.now()}`;
  const user = `f${Date.now() % 100000000}`;
  const headers = { 'x-dev-post': post, 'x-dev-user': user, 'x-dev-open-land': '1', 'Content-Type': 'application/json' };
  const cafe = await buildOwnedBuilding(page, headers, 'builtin:cafe');
  expect((await page.request.post('/api/business/validate', { headers, data: { objectId: cafe.id, description: 'coffee and cake' } })).status()).toBe(200);
  for (let i = 0; i < 2; i++) expect((await page.request.post('/api/business/staff', { headers, data: { objectId: cafe.id, delta: 1 } })).status()).toBe(200);
  const errors = await open(page, post, user);
  const start = await num(page, 'purse-coins');
  type Game = { getState: () => { island: { objects: { id: string; floors?: number }[] }; select: (o: unknown) => void } };
  type Eng = { focusObject: (id: string) => void; heightOfObject: (id: string) => number };
  const select = (): Promise<void> =>
    page.evaluate((id) => {
      const g = (window as unknown as { __game: Game }).__game.getState();
      g.select(g.island.objects.find((o) => o.id === id));
      (window as unknown as { __engine: Eng }).__engine.focusObject(id);
    }, cafe.id);
  await select();
  await waitFrames(page, 90);
  await expect(page.getByTestId('floor-tag')).toContainText('Floor 1 of 2');
  await expect(page.getByTestId('floor-tag')).toContainText('1,560');
  const low = await page.evaluate((id) => (window as unknown as { __engine: Eng }).__engine.heightOfObject(id), cafe.id);
  await page.screenshot({ path: 'e2e/shots/70-floor-before.png' });

  await page.getByTestId('floor-add').click();
  await expect(page.getByTestId('floor-tag')).toHaveText('Floor 2 of 2');
  await expect(page.getByTestId('floor-add')).toBeDisabled();
  // The floor is paid for. A sale may land in the same moment (the shop is open), so a little income is allowed for.
  await expect.poll(async () => { const left = await num(page, 'purse-coins'); return left >= start - 1560 && left < start - 1560 + 150; }).toBe(true);
  await waitFrames(page, 60);
  // The model on the island really is a storey taller.
  const high = await page.evaluate((id) => (window as unknown as { __engine: Eng }).__engine.heightOfObject(id), cafe.id);
  expect(high).toBeGreaterThan(low + 0.9);
  expect(await page.evaluate((id) => (window as unknown as { __game: Game }).__game.getState().island.objects.find((o) => o.id === id)?.floors, cafe.id)).toBe(2);
  await page.screenshot({ path: 'e2e/shots/71-floor-after.png' });
  // Come in close on the door: the two members of staff stand beside it.
  await page.evaluate(() => (window as unknown as { __game: { getState: () => { select: (o: unknown) => void } } }).__game.getState().select(null));
  const c = await page.evaluate((id) => (window as unknown as { __engine: { screenPositionOf: (i: string) => { x: number; y: number } | null } }).__engine.screenPositionOf(id), cafe.id);
  if (c) {
    await page.mouse.move(c.x, c.y);
    for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -260);
  }
  await waitFrames(page, 80);
  await page.screenshot({ path: 'e2e/shots/73-staff-at-door.png' });
  // Its ledger row carries its picture.
  await page.getByTestId('tool-ledger').click();
  await expect(page.getByTestId(`ledger-row-${cafe.id}`).locator('.lg-row__pic img, .lg-row__pic canvas')).toHaveCount(1);
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'e2e/shots/72-ledger-pictures.png' });
  expect(errors).toEqual([]);
});

test('browse the listed designs in the market grid and buy one', async ({ page }) => {
  const post = 'shelf-' + Date.now();
  const saleIds: string[] = [];
  const headers = { 'x-dev-post': post, 'x-dev-user': 'shelf' + Date.now() };
  try {
    for (const prompt of ['red seaside cafe', 'green apple tree', 'stone fountain', 'striped lighthouse']) {
      const created = await page.request.post('/api/assets/create', { headers, data: { prompt, footprint: [2, 2] } });
      expect(created.ok()).toBeTruthy();
      const { asset } = await created.json();
      const listed = await page.request.post('/api/market/list', { headers, data: { assetId: asset.id, price: 75 } });
      expect(listed.ok()).toBeTruthy();
      saleIds.push((await listed.json()).listing.id);
    }
    await open(page, post, 'buyer' + Date.now());
    await page.getByTestId('tool-market').click();
    const grid = page.locator('.market-grid');
    const cards = grid.locator('article');
    const count = await cards.count();
    expect(count).toBeGreaterThanOrEqual(4);
    // Cards in a row share their rows: pictures, names and buttons line up, and nothing leaves the page sideways.
    const aligned = () => grid.evaluate(el => {
      const all = [...el.querySelectorAll<HTMLElement>('article')];
      const body = el.closest('.mk-body')!;
      const frame = body.getBoundingClientRect();
      const rows = new Map<number, HTMLElement[]>();
      for (const card of all) {
        const top = Math.round(card.getBoundingClientRect().top);
        rows.set(top, [...(rows.get(top) ?? []), card]);
      }
      const level = (cards: HTMLElement[], part: string, edge: 'top' | 'bottom') => {
        const at = cards.map(card => card.querySelector(part)!.getBoundingClientRect()[edge]);
        return at.every(y => Math.abs(y - at[0]) < 1);
      };
      return body.scrollWidth <= body.clientWidth + 1
        && [...rows.values()].every(row => level(row, '.stall-model', 'bottom') && level(row, 'h3', 'top') && level(row, '.market-card__foot > *', 'top') && level(row, '.market-card__foot > *', 'bottom'))
        && all.every(card => {
          const box = card.getBoundingClientRect();
          return box.left >= frame.left - 1 && box.right <= frame.right + 1 && card.querySelector('.stall-model')!.getBoundingClientRect().height >= 32;
        });
    });
    for (const [width, height] of [[320, 568], [844, 390], [390, 740], [1280, 800]]) {
      await page.setViewportSize({ width, height });
      await expect.poll(aligned).toBe(true);
    }
    await cards.nth(3).scrollIntoViewIfNeeded();
    await expect(cards.nth(3)).toBeInViewport({ ratio: 0.9 });
    await expectLiveModel(cards.nth(3).locator('.stall-model'));
    await page.locator('.market__body').evaluate(el => el.scrollTo(0, 0));
    await expect(page.getByTestId('market').getByRole('slider')).toHaveCount(0);
    await page.screenshot({ path: 'e2e/shots/market-shelf.png' });
    await page.setViewportSize({ width: 390, height: 740 });
    const target = cards.first();
    const boughtId = (await target.getAttribute('data-testid'))!.replace('listing-', '');
    await target.locator('.stall-model').click();
    await expect(page.locator('.model-stage canvas')).toBeVisible();
    await expect(page.locator('.model-description')).toContainText('striped lighthouse');
    await expect(page.locator('.model-description')).toContainText('Coins per placement');
    await page.locator('.model-viewer').screenshot({ path: 'e2e/shots/market-design-detail.png' });
    await page.keyboard.press('Escape');
    await target.locator('.mk-buy').click();
    await expect(target).toContainText('Owned');
    await page.screenshot({ path: 'e2e/shots/market-shelf-mobile.png' });
    await page.getByTestId('market-close').click();
    await page.route('**/api/market', async route => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({ response, json: { ...data, listings: data.listings.slice(0, 3) } });
    });
    await page.getByTestId('tool-market').click();
    await expect(cards).toHaveCount(3);
    await expect.poll(aligned).toBe(true);
    await open(page, post, headers['x-dev-user']);
    await page.getByTestId('tool-market').click();
    await page.getByTestId('market-tab-mine').click();
    await page.getByTestId(`manage-${boughtId}`).click();
    const receipt = page.getByTestId(`mine-${boughtId}`).locator('.design-sales');
    await receipt.locator('summary').click();
    await expect(receipt).toContainText('75 Coins · fee 4 · received 71');
    await receipt.screenshot({ path: 'e2e/shots/market-sale-receipt.png' });
  } finally {
    for (const listingId of saleIds) await page.request.post('/api/market/unlist', { headers, data: { listingId } });
  }
});

test('models hold their pose on hover and rotate on drag in the opened viewer', async ({ page }) => {
  await open(page, 'model-input-' + Date.now(), 'visitor');
  await page.getByTestId('tool-market').click();
  const product = page.locator('.market-grid .stall-model').first();
  await expectLiveModel(product);
  const slot = (await product.boundingBox())!;
  await product.hover({ position: { x: 12, y: slot.height / 2 } });
  // A fractional CSS edge blends with the moving island. Compare the opaque product interior
  // so this still catches visual changes from either the rendered model or a CSS hover transform.
  await page.addStyleTag({ content: '.market-model-canvas { background-color: white; }' });
  const bounds = (await product.boundingBox())!;
  const x0 = Math.ceil(bounds.x) + 1, y0 = Math.ceil(bounds.y) + 1;
  const clip = {
    x: x0, y: y0,
    width: Math.floor(bounds.x + bounds.width) - x0 - 1,
    height: Math.floor(bounds.y + bounds.height) - y0 - 1,
  };
  const screenshotPose = () => page.screenshot({ clip });
  let pose = await screenshotPose();
  await expect.poll(async () => {
    const next = await screenshotPose();
    const settled = pose.equals(next);
    pose = next;
    return settled;
  }).toBe(true);
  await product.hover({ position: { x: slot.width - 12, y: slot.height / 2 } });
  expect(pose.equals(await screenshotPose())).toBe(true);

  await product.click();
  const model = page.locator('.model-stage canvas');
  await expect(model).toBeVisible();
  const stage = (await model.boundingBox())!;
  const x = stage.x + stage.width / 2, y = stage.y + stage.height / 2;
  await page.mouse.move(x, y);
  const front = await model.screenshot();
  await page.mouse.down();
  await page.mouse.move(x + 75, y + 20, { steps: 5 });
  await page.mouse.up();
  const turned = await model.screenshot();
  expect(front.equals(turned)).toBe(false);
  await page.mouse.move(x - 70, y);
  expect(turned.equals(await model.screenshot())).toBe(true);
  await page.getByRole('button', { name: 'Rotate right' }).click();
  expect(turned.equals(await model.screenshot())).toBe(false);
});

test('the three showcase models and the Create controls each fit on one screen', async ({ page }) => {
  await page.route('**/api/market', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), listings: [] } });
  });
  await open(page, 'showcase-' + Date.now(), 'visitor');
  await page.getByTestId('tool-market').click();
  const market = page.getByTestId('market');
  for (const [width, height] of [[1280, 800], [390, 740], [320, 568], [844, 390]]) {
    await page.setViewportSize({ width, height });
    await page.getByTestId('market-tab-browse').click();
    const models = market.locator('.stall-samples .stall-model');
    await expect(models).toHaveCount(3);
    for (const model of await models.all()) await expect(model).toBeInViewport({ ratio: 0.95 });
    for (const model of await models.all()) await expectLiveModel(model);
    await expect(market.getByRole('slider')).toHaveCount(0);
    if (width === 390) await market.screenshot({ path: 'e2e/shots/market-three.png' });
    await page.getByTestId('market-tab-create').click();
    await expect(market.getByTestId('choose-lot')).toBeInViewport({ ratio: 1 });
    const body = market.locator('.mk-body');
    expect(await body.evaluate(el => Math.max(el.scrollHeight - el.clientHeight, el.scrollWidth - el.clientWidth))).toBeLessThanOrEqual(1);
    if (width === 390) await market.screenshot({ path: 'e2e/shots/market-create-mobile.png' });
  }
});
