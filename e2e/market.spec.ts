import { expect, test, type Locator, type Page } from '@playwright/test';
import type { InitResponse, IslandDTO, StudioJobDTO } from '../src/shared/api/contracts';
import { placeObject } from '../src/shared/world/editor';
import { decodeGrid } from '../src/shared/world/terrain';
import { openGame, useFinishedLot, waitFrames } from './helpers';
import { buildOwnedBuilding, clickBuilding } from './ownedBuilding';

/**
 * Studio (mark a lot -> describe -> it is built there) and the marketplace,
 * through the real UI. The standalone dev server has a single user, so buying
 * from another player is covered by the server unit tests (market.test.ts).
 */

type Handle = { groundAt: (x: number, y: number) => { x: number; z: number } | null };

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

/** Screen position of the center of every visible tile (left part of the screen, clear of the Studio panel). */
const tileScreenMap = (page: Page): Promise<Record<string, { sx: number; sy: number }>> =>
  page.evaluate(() => {
    const e = (window as unknown as { __engine: Handle }).__engine;
    const best: Record<string, { sx: number; sy: number; err: number }> = {};
    for (let sy = 130; sy < 600; sy += 5)
      for (let sx = 120; sx < 840; sx += 5) {
        const g = e.groundAt(sx, sy);
        if (!g) continue;
        const key = `${Math.floor(g.x)},${Math.floor(g.z)}`;
        const err = Math.hypot(g.x - Math.floor(g.x) - 0.5, g.z - Math.floor(g.z) - 0.5);
        if (!best[key] || err < best[key].err) best[key] = { sx, sy, err };
      }
    return best;
  });

/** Drags out a w x d lot on open grass (or on sea when `onSea`). Returns its min-corner tile. */
const markLot = async (page: Page, island: IslandDTO, w: number, d: number, onSea = false, skip = 0): Promise<{ x: number; y: number }> => {
  const map = await tileScreenMap(page);
  const structures = island.objects.filter((o) => !/tree|bush|rock/.test(o.assetId));
  const want = onSea ? '0' : '1';
  for (const key of Object.keys(map)) {
    const [tx, ty] = key.split(',').map(Number);
    let ok = tx > 2 && ty > 2;
    for (let y = ty; y < ty + d && ok; y++)
      for (let x = tx; x < tx + w && ok; x++) {
        if (island.grid.t[y * island.grid.w + x] !== want || !map[`${x},${y}`]) ok = false;
        if (structures.some((o) => Math.hypot(o.x - x - 0.5, o.z - y - 0.5) < 3)) ok = false;
      }
    if (!ok || skip-- > 0) continue;
    const a = map[`${tx},${ty}`];
    const b = map[`${tx + w - 1},${ty + d - 1}`];
    await page.mouse.move(a.sx, a.sy);
    await page.mouse.down();
    await page.mouse.move((a.sx + b.sx) / 2, (a.sy + b.sy) / 2, { steps: 4 });
    await page.mouse.move(b.sx, b.sy, { steps: 4 });
    await page.mouse.up();
    return { x: tx, y: ty };
  }
  throw new Error(`no ${w}x${d} ${onSea ? 'sea' : 'grass'} lot on screen`);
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

test('a workshop stays on its lot while the player moves, browses, and inspects another model', async ({ page }) => {
  const post = 'queue-' + Date.now();
  const artist = 'queue' + Date.now().toString(36);
  await open(page, post, artist);
  const island = await islandOf(page, post);
  await page.getByTestId('tool-market').click();
  await page.getByTestId('market-tab-create').click();
  await page.getByTestId('choose-lot').click();
  const lot = await markLot(page, island, 2, 2);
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
  await page.getByTestId('create-prompt').fill('A fountain with a bronze fish');
  await page.getByTestId('create-go').click();
  try {
    // Even a slow acceptance cannot trap the player inside the designer.
    await expect(page.getByTestId('tool-market')).toBeVisible();
    await expect(page.getByTestId('editor')).toHaveCount(0);
    await expect(page.getByTestId('create-prompt')).toHaveCount(0);
    await page.getByTestId('tool-market').click();
    await expect(page.getByTestId('market')).toBeVisible();
  } finally { acknowledge(); }
  await page.getByTestId('market-close').click();
  const pin = page.getByTestId('studio-site-marker');
  const notice = page.getByTestId('studio-delivery');
  await expect(notice).toHaveAttribute('data-stage', 'queued');
  await expect(notice.getByRole('progressbar')).toBeVisible();
  const site = { islandId: island.id, x0: lot.x, y0: lot.y, w: 2, d: 2 };
  expect(queued?.site).toEqual(site);
  const position = async () => {
    const rect = await pin.boundingBox();
    if (!rect) throw new Error('The survey marker is off screen');
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  };
  const anchor = await position();
  expect(await page.evaluate(p => !document.elementFromPoint(p.x, p.y)?.closest('[data-testid="studio-delivery"]'), anchor)).toBe(true);
  await page.mouse.move(anchor.x, anchor.y);
  await page.mouse.wheel(0, -135);
  await expect.poll(async () => {
    const p = await position();
    return Math.hypot(p.x - anchor.x, p.y - anchor.y);
  }).toBeGreaterThan(2);
  await page.screenshot({ path: 'e2e/shots/workshop-on-island.png' });
  await page.setViewportSize({ width: 390, height: 740 });
  await page.evaluate(site => {
    (window as unknown as { __engine: { focusLand(rects: typeof site[]): void } }).__engine.focusLand([site]);
  }, site);
  await waitFrames(page, 85);
  const gauge = page.getByTestId('studio-delivery-progress');
  await expect(gauge).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: 'e2e/shots/workshop-on-island-phone.png' });
  const cafe = island.objects.find(o => o.assetId === 'builtin:cafe')!;
  await page.evaluate(id => {
    (window as unknown as { __engine: { focusObject(id: string): void } }).__engine.focusObject(id);
  }, cafe.id);
  await waitFrames(page, 75);
  await clickBuilding(page, cafe.id);
  await expect(page.getByTestId('building-summary')).toBeVisible();

  // A fresh client asks for its own receipt; a different island has no pin for this site.
  const url = new URL(page.url());
  url.searchParams.set('post', post + '-other');
  await page.goto(url.href);
  await expect(page.getByTestId('tool-market')).toBeVisible();
  await expect(pin).toHaveCount(0);
  await open(page, post, artist);
  await expect(notice.getByRole('progressbar')).toBeVisible();
  await page.getByTestId('tool-market').click();
  await page.locator('.stall-model').first().click();
  const model = page.locator('dialog.model-viewer[open]');
  await expect(model.locator('canvas')).toBeVisible();
  const nameBefore = await model.locator('h3').innerText();
  working = false;
  await expect.poll(() => page.evaluate(() => (window as unknown as {
    __game: { getState(): { studioJob?: { status: string } } }
  }).__game.getState().studioJob?.status)).toBe('ready');
  await expect(model.locator('h3')).toHaveText(nameBefore);
  await expect(model.getByTestId('studio-delivery-inspect')).toHaveCount(0);
  await model.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByTestId('market-close').click();
  await page.getByTestId('studio-delivery-inspect').click();
  const headers = { 'x-dev-user': artist, 'x-dev-post': post };
  const state: InitResponse = await (await page.request.get('/api/init', { headers })).json();
  expect(state.owned).toHaveLength(1);
  const design = state.assets.find(asset => asset.id === state.owned[0])!;
  await expect(page.getByRole('dialog', { name: design.name }).locator('canvas')).toBeVisible();
  expect(state.island.objects.some(o => o.assetId === design.id)).toBe(false);
  await page.getByTestId('studio-delivery-place').click();
  await page.getByTestId('studio-save').click();
  await expect(page.getByTestId('saved')).toBeVisible();
  const after: InitResponse = await (await page.request.get('/api/init', { headers })).json();
  expect(after.island.objects.filter(o => o.assetId === design.id && o.owner === state.viewer.userId)).toHaveLength(1);
  expect(after.wallet?.balance).toBe(state.wallet?.balance);
});

test('Studio shows the visual review phases from the receipt and leaves template results unmarked', async ({ page }) => {
  const post = 'review-' + Date.now();
  await open(page, post, 'review' + Date.now().toString(36));
  const island = await islandOf(page, post);
  await page.getByTestId('tool-market').click();
  await page.getByTestId('market-tab-create').click();
  await page.getByTestId('choose-lot').click();
  await markLot(page, island, 2, 2);
  const phases = ['reviewing', 'revising'];
  await page.route('**/api/assets/jobs/*', async route => {
    const phase = phases.shift();
    if (!phase) return route.continue();
    const response = await route.fetch();
    const { job } = await response.json();
    await route.fulfill({ json: { job: { id: job.id, prompt: job.prompt, createdAt: job.createdAt, site: job.site, status: 'generating', phase } } });
  });
  await page.getByTestId('create-prompt').fill('A small stone fountain');
  await page.getByTestId('create-go').click();
  await expect(page.getByTestId('studio-delivery')).toHaveAttribute('data-stage', 'reviewing');
  await expect(page.getByTestId('studio-delivery')).toHaveAttribute('data-stage', 'revising');
  await useFinishedLot(page);
  await expect(page.getByTestId('studio-done')).toBeVisible();
  await expect(page.getByTestId('studio-reviewed')).toHaveCount(0);
});

test('Studio recovers a missing receipt and delivers a usable design when the marked lot is blocked', async ({ page }) => {
  const post = 'studio-receipt-' + Date.now();
  const artist = 'receipt' + Date.now().toString(36);
  await open(page, post, artist);
  const island = await islandOf(page, post);
  await page.getByTestId('tool-market').click();
  await page.getByTestId('market-tab-create').click();
  await page.getByTestId('choose-lot').click();
  const mark = await markLot(page, island, 2, 2);
  // A response can briefly disappear on a connection change while the server finishes the order.
  await page.route('**/api/assets/jobs/*', route => route.fulfill({ status: 404, json: {} }), { times: 1 });
  await page.getByTestId('create-prompt').fill('A bronze fountain');
  await page.getByTestId('create-go').click();
  await expect(page.getByTestId('studio-delivery')).toHaveAttribute('data-stage', 'reconnecting');
  // A neighbour builds on the marked site through the same save API as the editor.
  const occupied = placeObject({ grid: decodeGrid(island.grid), objects: island.objects },
    { id: 'blocker', assetId: 'builtin:bench', x0: mark.x, y0: mark.y, quarterTurns: 0 });
  if (!occupied) throw new Error('Could not occupy the marked lot');
  const saved = await page.request.post('/api/island/save', { headers: { 'x-dev-user': 'neighbor', 'x-dev-post': post, 'x-dev-open-land': '1' },
    data: { revision: island.revision, grid: island.grid, objects: occupied.objects } });
  expect(saved.ok(), await saved.text()).toBe(true);
  await open(page, post, artist);
  await page.getByTestId('studio-delivery-inspect').click();
  const original = page.getByTestId('studio-delivery-place');
  if (await original.isEnabled()) await original.click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('no longer has room');
  await expect(page.getByTestId('studio-done')).toHaveCount(0);
  await page.getByTestId('studio-delivery-relocate').click();
  await expect(page.getByTestId('tool-objects')).toHaveAttribute('aria-selected', 'true');
  const state = await (await page.request.get('/api/init', { headers: { 'x-dev-user': artist, 'x-dev-post': post } })).json();
  expect(state.owned).toHaveLength(1);
  expect(state.island.objects.some((o: { assetId: string }) => o.assetId === state.owned[0])).toBe(false);
});

test('Studio: mark a lot, describe a landmark, it is built on that lot; then sell the design', async ({ page }) => {
  const post = `mk-flow-${Date.now()}`;
  const errors = await open(page, post);
  const island = await islandOf(page, post);
  const goldBefore = await num(page, 'purse-gold');
  const coinsBefore = await num(page, 'purse-coins');
  test.skip(goldBefore < 50, 'the shared dev user has spent its sandbox Gold in this server session');

  // Market -> Create is an invitation into the Studio.
  await page.getByTestId('tool-market').click();
  await page.getByTestId('market-tab-create').click();
  await expect(page.getByTestId('create-intro')).toBeVisible();
  await page.screenshot({ path: 'e2e/shots/21-studio-intro.png' });
  await page.getByTestId('choose-lot').click();
  await expect(page.getByTestId('market')).toHaveCount(0);
  await expect(page.getByTestId('studio-pick')).toBeVisible();
  await page.screenshot({ path: 'e2e/shots/22-studio-pick.png' });

  // Drag out a 2x2 lot on the island.
  const lot = await markLot(page, island, 2, 2);
  await expect(page.getByTestId('studio')).toBeVisible();
  await expect(page.getByTestId('studio-lot')).toContainText('2 × 2 lot');
  await page.getByTestId('create-prompt').fill('a golden dragon statue');
  await waitFrames(page, 20);
  await page.screenshot({ path: 'e2e/shots/23-studio-form.png' });
  const dailyDesign = (await page.getByTestId('create-go').innerText()).includes('Daily free design');
  await page.getByTestId('create-go').click();
  await useFinishedLot(page);

  // Built right there: the result card names it, Gold is charged, Coins are not.
  await expect(page.getByTestId('studio-name')).toHaveText(/Golden Dragon/i);
  // It was judged from the words alone.
  await expect(page.getByTestId('studio-verdict')).toHaveAttribute('data-category', 'landmark');
  await expect(page.getByTestId('studio-done').locator('img')).toBeVisible();
  // It was paid for with Gold: placing your own creation on your land costs no Coins.
  await expect(page.getByTestId('edit-cost')).toHaveText('No cost yet');
  await expect(page.getByTestId('studio-done')).toContainText('free to place');
  await waitFrames(page, 40);
  await page.screenshot({ path: 'e2e/shots/24-studio-done.png' });
  // Rotate turns the new piece where it stands.
  const rotOf = (): Promise<number | undefined> =>
    page.evaluate(() => {
      const s = (window as unknown as { __game: { getState: () => { edit: { state: { objects: { assetId: string; rot: number }[] } } | null } } }).__game.getState();
      return s.edit?.state.objects.filter((o) => o.assetId.startsWith('custom:') || !o.assetId.startsWith('builtin:')).pop()?.rot;
    });
  const rot0 = await rotOf();
  await page.getByTestId('studio-rotate').click();
  await expect.poll(rotOf).not.toBe(rot0);
  const cost = 0;
  if (cost <= coinsBefore) {
    await page.getByTestId('studio-save').click();
    await expect(page.getByTestId('studio-done')).toHaveCount(0);
    await expect(page.getByTestId('editor')).toHaveCount(0);
    // A clear word that it went through.
    await expect(page.getByTestId('saved')).toHaveText('Saved');
    const after = await (await page.request.get('/api/init', { headers: { 'x-dev-post': post } })).json();
    const placed = after.island.objects.find((o: { assetId: string }) => o.assetId.startsWith('gen:'));
    expect(placed).toBeTruthy();
    // Exactly on the marked lot: a 2x2 footprint whose min corner is the lot corner.
    expect(placed.x).toBe(lot.x + 1);
    expect(placed.z).toBe(lot.y + 1);
    expect(after.assets.find((a: { id: string }) => a.id === placed.assetId).footprint).toEqual([2, 2]);
    expect(after.wallet.balance).toBe(coinsBefore - cost);
    // A 2 x 2 lot costs 10 Gold, whatever stands on it.
    expect(after.gold.balance).toBe(goldBefore - (dailyDesign ? 0 : 10));
  } else {
    await page.getByTestId('edit-cancel').click();
  }

  // The design is in My designs and can be listed for sale.
  await page.getByTestId('tool-market').click();
  await page.getByTestId('market-tab-mine').click();
  // The newest design is first on the shelf, whole: a model, its ticket and its buttons inside the stall.
  const mine = page.locator('[data-testid^="mine-gen:"]').first();
  await expect(mine).toContainText(/Golden Dragon/i);
  const assetId = ((await mine.getAttribute('data-testid')) ?? '').replace('mine-', '');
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

test('Studio on a large lot delivers and saves a carved wooden gladius pendant as a small ornament', async ({ page }) => {
  const post = 'pendant-island';
  const artist = 'carver' + Date.now().toString(36);
  const prompt = '목재 글라디우스 장신구';
  await open(page, post, artist);
  const goldBefore = await num(page, 'purse-gold');
  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-objects').click();
  await page.getByTestId('asset-create').click();
  await markLot(page, await islandOf(page, post), 5, 1);
  await expect(page.getByTestId('studio-lot')).toContainText('5 × 1 lot');
  await page.getByTestId('create-prompt').fill(prompt);
  const offeredDaily = (await page.getByTestId('create-go').innerText()).includes('Daily free design');
  await page.getByTestId('create-go').click();
  await useFinishedLot(page);
  await expect(page.getByTestId('studio-verdict')).toHaveAttribute('data-category', 'decor', { timeout: 15_000 });
  expect(offeredDaily).toBe(true);
  await page.locator('.studio__preview').click();
  const viewer = page.getByRole('dialog');
  await expect(viewer.locator('canvas')).toBeVisible();
  await expect(viewer).toContainText(prompt);
  await expect(viewer).toContainText('1 × 1 · free to place');
  await viewer.locator('.model-panel').screenshot({ path: 'e2e/shots/studio-carved-pendant.png' });
  await viewer.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByTestId('studio-save').click();
  await expect(page.getByTestId('saved')).toHaveText('Saved');
  const response = await page.request.get('/api/init', { headers: { 'x-dev-user': artist, 'x-dev-post': post } });
  const state: InitResponse = await response.json();
  expect(state.gold?.balance).toBe(goldBefore);
  const design = state.assets.find(a => a.creatorId === state.viewer.userId && a.prompt === prompt);
  expect(design).toMatchObject({ category: 'decor', footprint: [1, 1] });
  expect(design?.recipe?.parts.length).toBeGreaterThan(0);
  expect(design?.blueprint).toBeUndefined();
  expect(state.island.objects.some(o => o.assetId === design!.id && o.owner === state.viewer.userId)).toBe(true);
});

test('Studio marks a lot longer than five tiles and builds a large building on all of it', async ({ page }) => {
  const post = `mk-large-${Date.now()}`;
  const artist = 'grand' + Date.now().toString(36);
  const prompt = '대형 오션뷰 카페';
  const errors = await open(page, post, artist);
  const island = await islandOf(page, post);
  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-objects').click();
  await page.getByTestId('asset-create').click();
  await expect(page.getByTestId('studio-pick')).toContainText('up to 12 × 12 tiles');
  // The starter island is small: take the longest clear run of grass it has.
  let size: [number, number] | undefined;
  for (const candidate of [[9, 6], [8, 6], [7, 5], [7, 4], [6, 4], [6, 3], [6, 2], [6, 1]] as [number, number][]) {
    if (await markLot(page, island, ...candidate).then(() => true, () => false)) { size = candidate; break; }
  }
  if (!size) throw new Error('no lot longer than five tiles on screen');
  const [w, d] = size;
  await expect(page.getByTestId('studio-lot')).toContainText(`${w} × ${d} lot`);
  await page.getByTestId('create-prompt').fill(prompt);
  await page.getByTestId('create-go').click();
  await useFinishedLot(page);
  await expect(page.getByTestId('studio-verdict')).toHaveAttribute('data-category', 'building', { timeout: 15_000 });
  await expect(page.getByTestId('studio-done')).toContainText(`${w}×${d}`);
  await waitFrames(page, 40);
  await page.screenshot({ path: 'e2e/shots/studio-large-building.png' });
  await page.getByTestId('studio-save').click();
  await expect(page.getByTestId('saved')).toHaveText('Saved');
  const state: InitResponse = await (await page.request.get('/api/init', { headers: { 'x-dev-user': artist, 'x-dev-post': post } })).json();
  const design = state.assets.find(a => a.creatorId === state.viewer.userId && a.prompt === prompt);
  expect(design).toMatchObject({ category: 'building', footprint: size });
  console.log('large Studio lot', size.join('x'));
  expect(state.island.objects.some(o => o.assetId === design!.id && o.owner === state.viewer.userId)).toBe(true);
  expect(errors).toEqual([]);
});

test('a Studio order placed while another is being made waits on its own lot and is made next', async ({ page }) => {
  const post = `mk-queue-${Date.now()}`;
  const artist = 'queue' + Date.now().toString(36);
  const errors = await open(page, post, artist);
  const island = await islandOf(page, post);
  // Hold the first design on the bench until the test lets it finish.
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/assets/jobs/*', async route => { await held; await route.continue(); });
  const order = async (prompt: string, skip: number) => {
    await page.getByTestId('tool-build').click();
    await page.getByTestId('tool-objects').click();
    await expect(page.getByTestId('asset-create')).toBeEnabled();
    await page.getByTestId('asset-create').click();
    await markLot(page, island, 1, 1, false, skip);
    await page.getByTestId('create-prompt').fill(prompt);
  };
  await order('a stone well', 0);
  await page.getByTestId('create-go').click();
  await expect(page.getByTestId('studio-delivery')).toBeVisible();
  await expect(page.getByTestId('editor')).toHaveCount(0);

  // The Studio is busy, and a new lot can still be marked: the order joins the queue.
  await order('a wooden bench', 30);
  await expect(page.getByTestId('studio-queue-hint')).toBeVisible();
  await expect(page.getByTestId('create-go')).toContainText('Add to the queue');
  await page.getByTestId('create-go').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);
  await expect(page.getByTestId('studio-queued')).toContainText('Waiting · 1');
  await order('a street lamp', 60);
  await page.getByTestId('create-go').click();
  await expect(page.getByTestId('studio-queued')).toHaveCount(2);
  await waitFrames(page, 20);
  await page.screenshot({ path: 'e2e/shots/studio-queue.png' });
  // One waiting order is taken back.
  await page.getByTestId('studio-queued-cancel').last().click();
  await expect(page.getByTestId('studio-queued')).toHaveCount(1);

  release();
  // The first finishes and stays on its lot; the second is made without being asked for again.
  await expect(page.getByTestId('studio-queued')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId('studio-delivery-inspect')).toHaveCount(2, { timeout: 30_000 });
  const state: InitResponse = await (await page.request.get('/api/init', { headers: { 'x-dev-user': artist, 'x-dev-post': post } })).json();
  const made = state.assets.filter(a => a.creatorId === state.viewer.userId).map(a => a.prompt);
  expect(made.sort()).toEqual(['a stone well', 'a wooden bench']);
  expect(errors).toEqual([]);
});

test('Studio from Build: sea lots accept boats and land lots accept land designs', async ({ page }) => {
  const post = `mk-build-${Date.now()}`;
  await open(page, post, `boat_${Date.now() % 100000000}`);
  const island = await islandOf(page, post);
  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-objects').click();
  await page.getByTestId('asset-create').click();
  await expect(page.getByTestId('studio-pick')).toBeVisible();

  // The same drag marks a berth on water. Guard against paying for a land design there.
  await markLot(page, island, 2, 2, true);
  await expect(page.getByTestId('studio-lot')).toContainText('2 × 2 lot');
  await page.getByTestId('create-prompt').fill('a bakery');
  await expect(page.getByTestId('create-go')).toBeDisabled();
  await page.getByTestId('create-prompt').fill('a boat alongside the cruise terminal');
  await expect(page.getByTestId('create-go')).toBeEnabled();
  await page.getByTestId('studio-lot').click();
  await expect(page.getByTestId('studio-pick')).toBeVisible();

  // Any lot up to 5x5 will do, whatever is going to stand on it.
  await markLot(page, island, 3, 3);
  await expect(page.getByTestId('studio-lot')).toContainText('3 × 3 lot');
  await page.getByTestId('create-prompt').fill('유람선');
  await expect(page.getByTestId('create-go')).toBeDisabled();
  // Nobody picks a kind: the Studio says that what it is follows from the description.
  await expect(page.getByTestId('studio-judge')).toBeVisible();
  await expect(page.locator('[data-testid^="kind-"]')).toHaveCount(0);

  // Marking again replaces the lot.
  await page.getByTestId('studio-lot').click();
  await expect(page.getByTestId('studio-pick')).toBeVisible();
  await markLot(page, island, 1, 1);
  await expect(page.getByTestId('studio-lot')).toContainText('1 × 1 lot');

  const gold = Number((await page.locator('.studio__purse span').first().innerText()).replace(/[^0-9]/g, ''));
  test.skip(gold < 5, 'the shared dev user has spent its sandbox Gold in this server session');
  await page.getByTestId('create-prompt').fill('pink blossom tree');
  await page.getByTestId('create-go').click();
  await useFinishedLot(page);
  await expect(page.getByTestId('studio-name')).toHaveText(/Pink Blossom/i);
  await page.getByTestId('studio-again').click();
  await expect(page.getByTestId('studio-pick')).toBeVisible();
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
  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-objects').click();
  await page.getByTestId('asset-create').click();
  await markLot(page, island, 2, 2);
  // A 2 x 2 lot costs 10 Gold.
  await page.getByTestId('create-prompt').fill('a market cart full of pumpkins');
  const gold = Number((await page.locator('.studio__purse span').first().innerText()).replace(/[^0-9]/g, ''));
  test.skip(gold < 5, 'the shared dev user has spent its sandbox Gold in this server session');
  await page.getByTestId('create-go').click();
  await useFinishedLot(page);
  await expect(page.getByTestId('studio-name')).toBeVisible();
  await page.getByTestId('studio-finish').click();
  // The new piece is left selected: Rotate is already there, next to it. Escape lets go of it.
  await expect(page.getByTestId('obj-rotate')).toBeVisible();
  await page.keyboard.press('Escape');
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
  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-objects').click();
  await page.getByTestId('asset-create').click();
  await markLot(page, island, 2, 2);
  await page.getByTestId('create-prompt').fill('a souvenir shop');
  await page.getByTestId('create-go').click();
  await useFinishedLot(page);
  await expect(page.getByTestId('studio-name')).toBeVisible();
  await page.getByTestId('studio-finish').click();
  await page.keyboard.press('Escape');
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
  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-objects').click();
  await page.getByTestId('asset-create').click();
  await markLot(page, island, 3, 2);
  // There is nothing to pick: only words.
  await expect(page.locator('[data-testid^="kind-"]')).toHaveCount(0);
  await page.getByTestId('create-prompt').fill('A high school with a clock over the door');
  await page.getByTestId('create-go').click();
  await useFinishedLot(page);
  const verdict = page.getByTestId('studio-verdict');
  await expect(verdict).toHaveAttribute('data-community', 'school');
  await expect(verdict).toContainText('School');
  await expect(verdict).toContainText('more residents');
  await waitFrames(page, 40);
  await page.screenshot({ path: 'e2e/shots/74-studio-school.png' });
  await page.getByTestId('studio-finish').click();
  await page.keyboard.press('Escape');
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

  // A gate asked for on a 3 x 1 lot is a decoration three tiles wide, not a door in the middle.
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
  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-objects').click();
  await page.getByTestId('asset-create').click();
  await markLot(page, island, 3, 2);
  await page.getByTestId('create-prompt').fill('a glass skywalk');
  await page.getByTestId('create-go').click();
  await useFinishedLot(page);
  await expect(page.getByTestId('studio-name')).toBeVisible();
  await page.getByTestId('studio-finish').click();
  await page.keyboard.press('Escape');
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
  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-objects').click();
  await page.getByTestId('asset-create').click();
  await markLot(page, island, 2, 2);
  await page.getByTestId('create-prompt').fill('a tall crystal obelisk');
  await page.getByTestId('create-go').click();
  await useFinishedLot(page);
  await expect(page.getByTestId('studio-name')).toBeVisible();
  await page.getByTestId('studio-finish').click();
  await page.keyboard.press('Escape');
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
