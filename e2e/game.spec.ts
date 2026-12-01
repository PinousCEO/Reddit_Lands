import { expect, test } from '@playwright/test';
import { engineStats, openGame, openSplash, waitFrames } from './helpers';

type Handle = { screenPositionOf: (id: string) => { x: number; y: number } | null; getMood: () => string };
const engine = 'window.__engine';

test('the island loads and renders a real scene without errors', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors = await openGame(page);
  await waitFrames(page, 30);
  const stats = await engineStats(page);
  expect(errors).toEqual([]);
  expect(stats.triangles).toBeGreaterThan(50_000);
  expect(stats.tufts).toBeGreaterThan(1_000);
  expect(stats.drawCalls).toBeLessThan(120);
  await expect(page.getByTestId('tag-level')).toHaveText('Hamlet');

  // The frame is not blank: sample the canvas and require real color variety.
  const png = await page.getByTestId('island-canvas').screenshot();
  expect(png.byteLength).toBeGreaterThan(150_000);
});

test('the API serves a stable island per post', async ({ request }) => {
  const a1 = await (await request.get('/api/init', { headers: { 'x-dev-post': 'e2e-a' } })).json();
  const a2 = await (await request.get('/api/init', { headers: { 'x-dev-post': 'e2e-a' } })).json();
  const b = await (await request.get('/api/init', { headers: { 'x-dev-post': 'e2e-b' } })).json();
  expect(a1.island).toEqual(a2.island);
  expect(a1.island.name).toBeTruthy();
  expect(b.island.grid.t).not.toEqual(a1.island.grid.t);
});

test('clicking a building selects it and shows who runs it and how it is doing', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openGame(page);
  await waitFrames(page, 20);
  const init = await (await page.request.get('/api/init')).json();
  const cafe = init.island.objects.find((o: { assetId: string }) => o.assetId === 'builtin:cafe');
  expect(cafe).toBeTruthy();
  const pos = await page.evaluate((id) => (window as unknown as { __engine: Handle }).__engine.screenPositionOf(id), cafe.id);
  expect(pos).not.toBeNull();
  if (!pos) return;
  await page.mouse.click(pos.x, pos.y);
  const card = page.getByTestId('building-summary');
  await expect(card).toBeVisible();
  await expect(card).toContainText('Seaside Cafe');
  // No build cost or footprint here: that is nobody else's business.
  await expect(card).not.toContainText('Build cost');
  await expect(card).not.toContainText('260');
  await expect(page.getByTestId('card-owner')).toHaveText('The village');
  await expect(card.getByTestId('building-profit')).toHaveText('0');
  await expect(page.getByTestId('object-actions')).toHaveCount(0);
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'e2e/shots/45-object-card.png' });
  // The camera glides to the selection: it ends up near the screen center.
  await waitFrames(page, 110);
  const after = await page.evaluate((id) => (window as unknown as { __engine: Handle }).__engine.screenPositionOf(id), cafe.id);
  expect(Math.abs((after?.x ?? 0) - 640)).toBeLessThan(90);
});

test('mood, grid and cinematic controls drive the engine', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openGame(page);
  // The clock's menu holds the light at a chosen time of day.
  await page.getByTestId('clock').click();
  await page.getByTestId('mood-dusk').click();
  expect(await page.evaluate(`${engine}.getMood()`)).toBe('dusk');
  await expect(page.getByTestId('mood-dusk')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('clock-held')).toHaveText('Dusk');
  // Photo mode lives in the same menu: it is a way of looking, not one of the island's main tools.
  await expect(page.locator('.dock').getByTestId('tool-cinematic')).toHaveCount(0);
  await page.getByTestId('tool-cinematic').click();
  await expect(page.getByTestId('cinematic-exit')).toBeVisible();
  await expect(page.locator('.hud')).toHaveClass(/hud--cinematic/);
  await page.getByTestId('cinematic-exit').click();
  await expect(page.getByTestId('cinematic-exit')).toHaveCount(0);

  // The island's numbers say what kind of day it is. The ledger has one door: its own button.
  await page.getByTestId('island-stats').click();
  await expect(page.getByTestId('stats-day')).toContainText('Tomorrow:');
  await expect(page.getByTestId('ledger')).toHaveCount(0);
  await page.screenshot({ path: 'e2e/shots/stats-day-note.png' });
  await page.getByTestId('island-stats').click();
  await expect(page.getByTestId('stats-day')).toHaveCount(0);
  await page.getByTestId('tool-ledger').click();
  await expect(page.getByTestId('ledger')).toBeVisible();
});

test('the inline feed view is a title screen with the logo and an enter button, and starts no 3D engine', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 512 });
  const errors = await openSplash(page);
  const title = page.getByRole('heading', { level: 1 });
  await expect(title).toHaveCount(1);
  await expect(title).toHaveAccessibleName('Lands');
  const logo = page.getByRole('img', { name: 'Lands', exact: true });
  await expect(logo).toBeVisible();
  const scene = page.getByTestId('splash-art').locator('img.splash-scene__image');
  for (const image of [logo, scene]) {
    await image.evaluate((element: HTMLImageElement) => element.decode());
  }
  expect(errors).toEqual([]);
  await expect(page.getByTestId('enter')).toBeVisible();
  await expect(page.locator('canvas')).toHaveCount(0);
  expect(await page.evaluate(() => '__engine' in window && !!(window as unknown as { __engine?: unknown }).__engine)).toBe(false);
  // Reddit opens a separate game document. Hold both its network and render
  // dependencies so a second title card cannot slip through between frames.
  let releaseIsland!: () => void;
  let releaseEngine!: () => void;
  const islandGate = new Promise<void>(resolve => { releaseIsland = resolve; });
  const engineGate = new Promise<void>(resolve => { releaseEngine = resolve; });
  await page.route('**/api/init*', async route => { await islandGate; await route.continue(); });
  const engineChunk = /\/IslandCanvas(?:-[^/?]+)?\.(?:js|tsx)(?:\?.*)?$/;
  await page.route(engineChunk, async route => { await engineGate; await route.continue(); });
  try {
    await page.getByTestId('enter').click();
    const game = page.locator('.app--expanded');
    await expect(game.getByRole('status')).toBeVisible();
    await expect(game.getByTestId('logo')).toHaveCount(0);
    await expect(game.getByTestId('splash-art')).toHaveCount(0);
    const fetchingEngine = page.waitForRequest(engineChunk);
    releaseIsland();
    await fetchingEngine;
    await expect(game.getByRole('status')).toBeVisible();
    await expect(game.getByTestId('logo')).toHaveCount(0);
  } finally { releaseIsland(); releaseEngine(); }
  await expect(page.getByTestId('island-canvas')).toBeVisible();
});

test('a direct game entry can retry a failed arrival without showing the title again', async ({ page }) => {
  let offline = true;
  await page.route('**/api/init*', async route => {
    if (offline) await route.fulfill({ status: 503, body: 'Island unavailable' });
    else await route.continue();
  });
  await page.goto('/game.html?quality=low');
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('The island could not be reached');
  await expect(page.getByTestId('logo')).toHaveCount(0);
  offline = false;
  await alert.getByRole('button').click();
  await expect(page.getByTestId('island-canvas')).toBeVisible();
});

test('the motion setting switches the harbor cover from animated to still without closing it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 512 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const errors = await openSplash(page);
  const art = page.getByTestId('splash-art');
  const running = () => art.evaluate(el => el.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length);
  await expect.poll(running).toBeGreaterThan(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => page.locator('.splash').evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
  await expect(page.getByRole('img', { name: 'Lands' })).toBeVisible();
  await page.getByTestId('enter').focus();
  await page.keyboard.press('Enter');
  await page.waitForURL(/game\.html/);
  expect(errors).toEqual([]);
});

test('an island arriving after its artwork does not restart the opening shot', async ({ page }) => {
  let release!: () => void;
  const waitingForIsland = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/init*', async route => {
    await waitingForIsland;
    await route.continue();
  });
  await page.goto('/splash.html', { waitUntil: 'domcontentloaded' });
  const originalCover = await page.locator('.splash[data-logo-ready="true"]').elementHandle().finally(release);
  await expect(page.getByTestId('enter')).toBeVisible();
  expect(await originalCover.evaluate(el => el === document.querySelector('.splash'))).toBe(true);
});

test('phone layout: controls do not overlap', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await openGame(page, 'adaptive=0&quality=medium');
  const tag = await page.getByTestId('island-tag').boundingBox();
  const moods = await page.locator('.moods').boundingBox();
  expect(tag && moods).toBeTruthy();
  if (tag && moods) expect(tag.x + tag.width).toBeLessThanOrEqual(moods.x + 1);
});
