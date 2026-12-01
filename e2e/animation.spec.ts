import { expect, test, type Page } from '@playwright/test';
import { openGame, waitFrames } from './helpers';

/**
 * Edits must animate: painted land rises and settles, grass grows in, placed
 * objects pop in. Captures mid-animation frames for review and measures how
 * the picture changes over time inside the edited area.
 */

type Obj = { assetId: string; x: number; z: number };
type Island = { grid: { w: number; t: string }; objects: Obj[] };
type Handle = { groundAt: (x: number, y: number) => { x: number; z: number } | null };

/** A screen point in the middle of open meadow: grass all around, nothing built nearby. */
const findMeadow = async (page: Page, island: Island): Promise<{ sx: number; sy: number }> => {
  const points = await page.evaluate(() => {
    const e = (window as unknown as { __engine: Handle }).__engine;
    const out: { sx: number; sy: number; x: number; z: number }[] = [];
    for (let sy = 220; sy < 560; sy += 10)
      for (let sx = 260; sx < 1020; sx += 10) {
        const g = e.groundAt(sx, sy);
        if (g) out.push({ sx, sy, x: g.x, z: g.z });
      }
    return out;
  });
  let best: { sx: number; sy: number; score: number } | null = null;
  for (const p of points) {
    const tx = Math.floor(p.x);
    const ty = Math.floor(p.z);
    let grass = 0;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) if (island.grid.t[(ty + dy) * island.grid.w + tx + dx] === '1') grass++;
    let near = 0;
    for (const o of island.objects) {
      const d = Math.hypot(o.x - p.x, o.z - p.z);
      if (d < 3.5) near += o.assetId.includes('tree') || o.assetId.includes('bush') || o.assetId.includes('rock') ? 1 : 6;
    }
    const score = grass - near * 4;
    if (!best || score > best.score) best = { sx: p.sx, sy: p.sy, score };
  }
  if (!best) throw new Error('no meadow');
  return best;
};

/** Mean absolute pixel difference between two same-size PNG screenshots (decoded in the page). */
const diff = (page: Page, a: Buffer, b: Buffer): Promise<number> =>
  page.evaluate(
    async ([x, y]) => {
      const load = async (b64: string): Promise<ImageData> => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext('2d');
        if (!ctx) throw new Error('2d');
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, c.width, c.height);
      };
      const p = await load(x);
      const q = await load(y);
      let sum = 0;
      for (let i = 0; i < p.data.length; i += 4) sum += Math.abs(p.data[i] - q.data[i]) + Math.abs(p.data[i + 1] - q.data[i + 1]) + Math.abs(p.data[i + 2] - q.data[i + 2]);
      return sum / (p.data.length / 4) / 3;
    },
    [a.toString('base64'), b.toString('base64')]
  );

test('painted land and grass animate in instead of popping', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const post = `anim-${Date.now()}`;
  await openGame(page, `adaptive=0&quality=high&post=${post}`);
  await waitFrames(page, 20);
  await page.mouse.move(640, 400);
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -240);
  await waitFrames(page, 70);

  const island = (await (await page.request.get('/api/init', { headers: { 'x-dev-post': post } })).json()).island as Island;
  const m = await findMeadow(page, island);
  const clip = { x: Math.max(0, m.sx - 230), y: Math.max(0, m.sy - 150), width: 460, height: 300 };

  await page.getByTestId('tool-build').click();
  const stroke = async (): Promise<void> => {
    await page.mouse.move(m.sx - 50, m.sy);
    await page.mouse.down();
    await page.mouse.move(m.sx + 50, m.sy + 10, { steps: 8 });
    await page.mouse.up();
    await page.mouse.move(m.sx, m.sy - 140); // move the brush cursor out of the clip
  };

  // 1. Dig a pond into the meadow.
  await page.getByTestId('terrain-0').click();
  await page.getByTestId('brush-3').click();
  const before = await page.screenshot({ clip });
  await stroke();
  const pondEarly = await page.screenshot({ path: 'e2e/shots/12-anim-0-pond-early.png', clip });
  await page.waitForTimeout(1500);
  const pond = await page.screenshot({ path: 'e2e/shots/12-anim-1-pond.png', clip });

  // 2. Fill it back with grass and watch the land and blades come up.
  await page.getByTestId('terrain-1').click();
  await stroke();
  const early = await page.screenshot({ path: 'e2e/shots/12-anim-2-grass-early.png', clip });
  await page.waitForTimeout(140);
  const mid = await page.screenshot({ path: 'e2e/shots/12-anim-3-grass-mid.png', clip });
  await page.waitForTimeout(1500);
  const settled = await page.screenshot({ path: 'e2e/shots/12-anim-4-grass-settled.png', clip });

  const dPond = await diff(page, before, pond);
  const dPondEarly = await diff(page, pondEarly, pond);
  const dEarly = await diff(page, early, settled);
  const dMid = await diff(page, mid, settled);
  const dBack = await diff(page, before, settled);
  console.log('anim diffs', JSON.stringify({ dPond, dPondEarly, dEarly, dMid, dBack }));

  // The pond is a big visible change, and it was not finished right after the stroke.
  expect(dPond).toBeGreaterThan(6);
  expect(dPondEarly).toBeGreaterThan(dPond * 0.25);
  // Refilling: early frame is far from the final picture, the middle frame is closer.
  expect(dEarly).toBeGreaterThan(dPond * 0.25);
  expect(dMid).toBeLessThan(dEarly);
  // And it ends up closer to the original meadow than the pond was. (Not equal:
  // the pond legitimately cleared rocks/trees and replaced other ground with grass.)
  expect(dBack).toBeLessThan(dPond);

  // 3. A placed object pops in over several frames.
  await page.getByTestId('tool-objects').click();
  await page.getByTestId('group-1').click();
  await page.getByTestId('asset-builtin:tree_blossom').click();
  await page.mouse.click(m.sx, m.sy);
  await page.mouse.move(m.sx, m.sy - 140);
  await page.waitForTimeout(60);
  const treeEarly = await page.screenshot({ path: 'e2e/shots/12-anim-5-object-early.png', clip });
  await page.waitForTimeout(1000);
  const treeDone = await page.screenshot({ path: 'e2e/shots/12-anim-6-object-settled.png', clip });
  expect(await diff(page, treeEarly, treeDone)).toBeGreaterThan(1);
});
