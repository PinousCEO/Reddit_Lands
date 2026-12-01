import { expect, test, type Page } from '@playwright/test';
import { openGame, waitFrames } from './helpers';

/**
 * Review shots of the lot effects (spotlight, outline, light column, motes,
 * landing burst), driven through the engine API so every state can be held
 * still. Also asserts the spotlight really darkens the surroundings and keeps
 * the lot bright.
 */

type Rect = { x0: number; y0: number; w: number; d: number };
type Handle = {
  setLotFx: (r: Rect | null, busy?: boolean) => void;
  burstLot: () => void;
  groundAt: (x: number, y: number) => { x: number; z: number } | null;
};

/** Mean brightness (0..255) of a screen region. */
const brightness = async (page: Page, clip: { x: number; y: number; width: number; height: number }): Promise<number> => {
  const png = await page.screenshot({ clip });
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d');
    if (!ctx) return 0;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11;
    return sum / (d.length / 4);
  }, png.toString('base64'));
};

test('lot spotlight and effects', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const post = `fx-${Date.now()}`;
  await openGame(page, `adaptive=0&quality=high&post=${post}`);
  await waitFrames(page, 20);
  const island = (await (await page.request.get('/api/init', { headers: { 'x-dev-post': post } })).json()).island as {
    grid: { w: number; t: string };
    objects: { assetId: string; x: number; z: number }[];
  };

  // A 3x2 lot on open grass, away from buildings.
  let rect: Rect | null = null;
  const structures = island.objects.filter((o) => !/tree|bush|rock/.test(o.assetId));
  for (let y = 12; y < 28 && !rect; y++)
    for (let x = 12; x < 28 && !rect; x++) {
      let ok = true;
      for (let dy = 0; dy < 2 && ok; dy++) for (let dx = 0; dx < 3 && ok; dx++) if (island.grid.t[(y + dy) * island.grid.w + x + dx] !== '1') ok = false;
      if (ok && structures.every((o) => Math.hypot(o.x - x - 1.5, o.z - y - 1) > 3.5)) rect = { x0: x, y0: y, w: 3, d: 2 };
    }
  expect(rect).not.toBeNull();
  if (!rect) return;

  // Where the lot is on screen, and a far corner of the island view for comparison.
  const lotScreen = await page.evaluate((r) => {
    const e = (window as unknown as { __engine: Handle }).__engine;
    for (let sy = 100; sy < 700; sy += 4)
      for (let sx = 100; sx < 1180; sx += 4) {
        const g = e.groundAt(sx, sy);
        if (g && Math.abs(g.x - (r.x0 + r.w / 2)) < 0.25 && Math.abs(g.z - (r.y0 + r.d / 2)) < 0.25) return { sx, sy };
      }
    return null;
  }, rect);
  expect(lotScreen).not.toBeNull();
  if (!lotScreen) return;
  const lotClip = { x: lotScreen.sx - 14, y: lotScreen.sy - 8, width: 28, height: 16 };
  const farClip = { x: 40, y: 640, width: 160, height: 120 }; // open water, bottom-left

  const lotBefore = await brightness(page, lotClip);
  const farBefore = await brightness(page, farClip);

  // 1. Lot marked, idle.
  await page.evaluate((r) => (window as unknown as { __engine: Handle }).__engine.setLotFx(r, false), rect);
  await page.waitForTimeout(900);
  await page.screenshot({ path: 'e2e/shots/25-lotfx-idle.png' });
  const farIdle = await brightness(page, farClip);
  const lotIdle = await brightness(page, lotClip);
  expect(farIdle).toBeLessThan(farBefore * 0.8); // the surroundings dim
  expect(lotIdle).toBeGreaterThan(lotBefore * 0.9); // the lot does not

  // 2. Work underway: deeper dark, light column, flurry, camera glides in.
  await page.evaluate((r) => (window as unknown as { __engine: Handle }).__engine.setLotFx(r, true), rect);
  await page.waitForTimeout(1900);
  await page.screenshot({ path: 'e2e/shots/26-lotfx-busy.png' });
  expect(await brightness(page, farClip)).toBeLessThan(farBefore * 0.62);

  // 3. Landing burst.
  await page.evaluate(() => {
    const e = (window as unknown as { __engine: Handle }).__engine;
    e.setLotFx(null, false);
    e.burstLot();
  });
  await page.waitForTimeout(260);
  await page.screenshot({ path: 'e2e/shots/27-lotfx-burst.png' });

  // 4. Afterwards the island is fully lit again.
  await page.waitForTimeout(3200);
  // (The camera glided in during step 2, so screen regions are no longer comparable: read the engine's own value.)
  const spot = await page.evaluate(() => (window as unknown as { __engine: { spot: number } }).__engine.spot);
  expect(spot).toBeLessThan(0.02);
});
