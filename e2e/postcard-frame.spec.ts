import { test, expect, type Page } from '@playwright/test';
import type { Object3D, OrthographicCamera, Vector3 } from 'three';
import type { InitResponse, SaveIslandResponse } from '../src/shared/api/contracts';
import type { PlacedObject } from '../src/shared/world/islandGenerator';
import { openGame } from './helpers';
import { clickBuilding } from './ownedBuilding';

type TestView = { target: Vector3; offset: Vector3; zoom: number };
type Engine = {
  scene: Object3D;
  groundHeight(x: number, z: number): number;
  rig: { camera: OrthographicCamera; captureView(): TestView; restoreView(view: TestView): void; isMoving(): boolean };
};
const shots = 'C:/Users/dlfgu/AppData/Local/Temp/lands-judge-eye/';

/** Places a photo frame through the normal save route on the first free tile near the village square. */
async function placeFrame(page: Page, headers: Record<string, string>): Promise<PlacedObject> {
  for (let attempt = 0; attempt < 60; attempt++) {
    const { island }: InitResponse = await (await page.request.get('/api/init', { headers })).json();
    const ring = 2 + Math.floor(attempt / 8), turn = (attempt % 8) * Math.PI / 4;
    const x = Math.floor(island.grid.w / 2 + ring * Math.cos(turn)) + .5, z = Math.floor(island.grid.h / 2 + ring * Math.sin(turn)) + .5;
    const frame = { id: 'frame-' + attempt, assetId: 'builtin:photo_frame', x, z, rot: 0, scale: 1 };
    const saved = await page.request.post('/api/island/save', { headers, data: { revision: island.revision, grid: island.grid, objects: [...island.objects, frame] } });
    if (!saved.ok()) continue;
    const placed = ((await saved.json()) as SaveIslandResponse).island.objects.find(o => o.id === frame.id);
    if (placed) return placed;
  }
  throw new Error('No free tile for the photo frame');
}

/** Looks straight at the easel, close enough to read the print. */
async function lookAt(page: Page, frame: PlacedObject, tiles: number, grid = 40) {
  await page.evaluate(({ x, z, tiles, grid }) => {
    const e = (window as unknown as { __engine: Engine }).__engine;
    const view = e.rig.captureView();
    const wx = x - grid / 2, wz = z - grid / 2;
    view.target.set(wx, e.groundHeight(wx, wz) + .75, wz);
    view.offset.set(.32, .62, 1).normalize().multiplyScalar(120);
    view.zoom = (e.rig.camera.right - e.rig.camera.left) / tiles;
    e.rig.restoreView(view);
  }, { x: frame.x, z: frame.z, tiles, grid });
  await page.waitForFunction(() => !(window as unknown as { __engine: Engine }).__engine.rig.isMoving());
}

const printOnEasel = (page: Page, id: string) =>
  page.evaluate(id => {
    const photo = (window as unknown as { __engine: Engine }).__engine.scene.getObjectByName('postcard-photo-' + id);
    let card: string | undefined;
    photo?.traverse(o => { card ??= o.userData.card; });
    return card ?? null;
  }, id);

test('a photo frame shows the owner’s postcard to a visiting neighbor', async ({ page }) => {
  test.setTimeout(150_000);
  const post = 'frame-' + Date.now(), owner = 'Fern' + Date.now().toString(36);
  const headers = { 'x-dev-post': post, 'x-dev-user': owner, 'x-dev-open-land': '1' };
  const frame = await placeFrame(page, headers);
  expect(frame.owner).toBe('t2_' + owner);
  const errors = await openGame(page, 'post=' + post + '&user=' + owner + '&quality=medium');

  // Take a postcard. The places it can hang are named, never given map coordinates.
  await page.getByTestId('harbor-photo-open').click();
  await page.getByTestId('photo-shutter').click();
  await expect(page.getByTestId('postcard-print').locator('img')).toBeVisible();
  const targets = await page.getByLabel('Your shop').locator('option').allInnerTexts();
  expect(targets).toContain('Photo frame 1');
  for (const label of targets) expect(label).not.toMatch(/\d+(\.\d+)?\s*,\s*\d/);
  await page.getByRole('button', { name: 'Keep postcard' }).click();
  await expect(page.getByRole('status')).toHaveText('Kept in your album.');
  await page.getByRole('button', { name: 'Leave postcards' }).click();

  // On the island: tap the easel, choose a print from the album and hang it.
  await lookAt(page, frame, 3.4);
  await clickBuilding(page, frame.id);
  await page.getByTestId('frame-photo').click();
  const sheet = page.getByTestId('photo-frame-sheet');
  await expect(sheet).toContainText('Pick a print from your album');
  await sheet.getByRole('button', { name: /Show print from/ }).first().click();
  await expect(sheet.getByTestId('photo-frame-print')).toBeVisible();
  await page.waitForTimeout(700);
  await page.screenshot({ path: shots + 'frame-owner-choose-desktop.png' });
  await sheet.getByRole('button', { name: 'Show this print' }).click();
  await expect(sheet.getByRole('status')).toHaveText('Now on display.');
  const cardId = (await (await page.request.get('/api/shop-postcard/' + frame.id, { headers })).json()).card.id as string;
  // The whole sheet, frame and shelf, fits a phone screen.
  await page.setViewportSize({ width: 390, height: 780 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: shots + 'frame-owner-phone.png' });
  for (const part of ['.frame-sheet__frame', '.frame-sheet__shelf']) {
    const r = (await sheet.locator(part).boundingBox())!;
    expect(r.x >= 0 && r.y >= 0 && r.x + r.width <= 390 && r.y + r.height <= 780, part).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await sheet.getByRole('button', { name: 'Close photo frame' }).click();
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => printOnEasel(page, frame.id), { timeout: 15_000 }).toBe(cardId);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
  await page.screenshot({ path: shots + 'frame-owner-desktop.png' });

  // A neighbor sees the print on the easel, and a tap opens it large.
  const neighbor = { ...headers, 'x-dev-user': 'Olive' + Date.now().toString(36) };
  await openGame(page, 'post=' + post + '&user=' + neighbor['x-dev-user'] + '&quality=medium');
  await lookAt(page, frame, 3.4);
  await expect.poll(() => printOnEasel(page, frame.id), { timeout: 15_000 }).toBe(cardId);
  await page.waitForTimeout(500);
  await page.screenshot({ path: shots + 'frame-visitor-island-desktop.png' });
  await clickBuilding(page, frame.id);
  await expect(sheet.getByTestId('photo-frame-print')).toBeVisible();
  await expect(sheet).toContainText('Photo by u/' + owner);
  await expect(sheet.getByRole('button', { name: 'Show this print' })).toHaveCount(0);
  await page.waitForTimeout(700);
  await page.screenshot({ path: shots + 'frame-visitor-sheet-desktop.png' });
  // The neighbor's own request cannot change it.
  expect((await page.request.post('/api/shop-postcard/' + frame.id, { headers: neighbor, data: { cardId: null } })).status()).toBe(403);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);

  // Phone size.
  await page.setViewportSize({ width: 390, height: 780 });
  await lookAt(page, frame, 2.6);
  await page.waitForTimeout(500);
  await page.screenshot({ path: shots + 'frame-visitor-island-phone.png' });
  await clickBuilding(page, frame.id);
  await expect(sheet.getByTestId('photo-frame-print')).toBeVisible();
  await page.waitForTimeout(700);
  await page.screenshot({ path: shots + 'frame-visitor-sheet-phone.png' });
  const box = await sheet.locator('.frame-sheet__frame').boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  expect(errors).toEqual([]);
});
