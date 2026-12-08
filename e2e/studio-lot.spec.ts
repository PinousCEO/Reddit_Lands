import { expect, test, type Page } from '@playwright/test';
import { openGame, waitFrames } from './helpers';

/**
 * Create new marks the spot on the island itself, with the real ground in view. Ordering a piece there must not
 * cost the player what they were decorating: the draft stays on screen while the piece is made, and the finished
 * piece is set down on its spot in the same draft.
 */

type Island = { revision: number; grid: { w: number; h: number; t: string }; objects: { id: string; assetId: string; x: number; z: number; owner?: string }[] };
type Handle = { groundAt: (x: number, y: number) => { x: number; z: number } | null; focusLand: (rects: { x0: number; y0: number; w: number; d: number }[]) => void };
type Game = { getState: () => { edit: { tool: string; state: { objects: { assetId: string }[] } } | null; island: Island; studioJob: { status: string } | null } };

const tileScreenMap = (page: Page): Promise<Record<string, { sx: number; sy: number }>> =>
  page.evaluate(() => {
    const e = (window as unknown as { __engine: Handle }).__engine;
    const best: Record<string, { sx: number; sy: number; err: number }> = {};
    for (let sy = 120; sy < 600; sy += 5)
      for (let sx = 120; sx < 1160; sx += 5) {
        const g = e.groundAt(sx, sy);
        if (!g) continue;
        const key = `${Math.floor(g.x)},${Math.floor(g.z)}`;
        const err = Math.hypot(g.x - Math.floor(g.x) - 0.5, g.z - Math.floor(g.z) - 0.5);
        if (!best[key] || err < best[key].err) best[key] = { sx, sy, err };
      }
    return best;
  });
const draft = (page: Page) => page.evaluate(() => {
  const s = (window as unknown as { __game: Game }).__game.getState();
  return s.edit ? { tool: s.edit.tool, objects: s.edit.state.objects.length, assets: s.edit.state.objects.map(o => o.assetId) } : null;
});

test('Create new marks a spot on the island, and ordering there keeps what the player was building', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const user = `k${Date.now() % 100000000}`;
  // An open 5 × 4 patch of grass, found before the game opens, and bought through the game's own API.
  let post = '';
  let lot: { x: number; y: number } | undefined;
  for (let attempt = 0; attempt < 12 && !lot; attempt++) {
    post = `lot-${Date.now()}-${attempt}`;
    const c = (await (await page.request.get('/api/init', { headers: { 'x-dev-post': post, 'x-dev-user': user } })).json()).island as Island;
    for (let ty = 4; ty < c.grid.h - 7 && !lot; ty++)
      for (let tx = 4; tx < c.grid.w - 8 && !lot; tx++) {
        let ok = true;
        for (let y = ty; y < ty + 4 && ok; y++)
          for (let x = tx; x < tx + 5 && ok; x++) if (c.grid.t[y * c.grid.w + x] !== '1' || c.objects.some(o => Math.hypot(o.x - x - 0.5, o.z - y - 0.5) < 1.6)) ok = false;
        if (ok) lot = { x: tx, y: ty };
      }
  }
  if (!lot) throw new Error('No open 5 × 4 grass plot.');
  const headers = { 'x-dev-post': post, 'x-dev-user': user };
  const rect = { x0: lot.x, y0: lot.y, w: 5, d: 4 };
  const quote = await (await page.request.post('/api/land/quote', { headers, data: rect })).json() as { price: number };
  expect(quote.price).toBe(0);
  expect((await page.request.post('/api/land/buy', { headers, data: { ...rect, expectedPrice: 0 } })).ok()).toBe(true);

  const errors = await openGame(page, `adaptive=0&quality=medium&land=1&post=${post}&user=${user}`);
  await page.getByTestId('tool-build').click();
  await page.evaluate((r) => (window as unknown as { __engine: Handle }).__engine.focusLand([r]), rect);
  await waitFrames(page, 110);
  const map = await tileScreenMap(page);
  const at = (dx: number, dy: number): { sx: number; sy: number } => {
    const tile = map[`${lot!.x + dx},${lot!.y + dy}`];
    if (!tile) throw new Error(`The camera did not frame plot tile +${dx},+${dy}.`);
    return tile;
  };

  // The player decorates first: a tree on the far column of the plot. It is not saved.
  await page.getByTestId('tool-objects').click();
  await page.getByTestId('group-1').click();
  await page.getByTestId('asset-builtin:tree_round').click();
  const bare = (await draft(page))!.objects;
  await page.mouse.click(at(4, 0).sx, at(4, 0).sy);
  await expect.poll(async () => (await draft(page))?.objects).toBe(bare + 1);
  await expect(page.getByTestId('edit-undo')).toBeEnabled();

  // Create new: the island stays in view and asks for the spot. The panel says the draft is safe.
  await page.getByTestId('asset-create').click();
  await expect(page.getByTestId('studio-pick')).toBeVisible();
  await expect(page.getByTestId('studio-draft-safe')).toBeVisible();
  await expect(page.getByTestId('workshop')).toHaveCount(0);
  await page.screenshot({ path: 'e2e/shots/studio-lot-1-pick.png' });
  await page.mouse.move(at(0, 1).sx, at(0, 1).sy);
  await page.mouse.down();
  await page.mouse.move(at(1, 2).sx, at(1, 2).sy, { steps: 4 });
  await page.mouse.move(at(2, 3).sx, at(2, 3).sy, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByTestId('studio')).toBeVisible();
  await expect(page.getByTestId('studio-lot')).toContainText('3 × 3');
  await waitFrames(page, 20);
  await page.screenshot({ path: 'e2e/shots/studio-lot-2-describe.png' });

  // The order goes in. The editor is still open, the tree is still in the draft, and nothing was saved or thrown away.
  await page.getByTestId('create-prompt').fill('a welcome statue with open arms');
  await page.getByTestId('create-go').click();
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect.poll(async () => (await draft(page))?.objects).toBe(bare + 1);
  expect((await draft(page))!.assets).toContain('builtin:tree_round');
  await expect(page.getByTestId('edit-undo')).toBeEnabled();
  const before = (await (await page.request.get('/api/init', { headers })).json()).island as Island;
  expect(before.objects.some(o => o.assetId === 'builtin:tree_round' && o.owner)).toBe(false);

  // The finished piece waits on its spot and is set down into the same draft: tree and statue are saved together.
  const view = page.getByTestId('studio-delivery-inspect');
  await expect(view).toBeVisible({ timeout: 30_000 });
  await waitFrames(page, 20);
  await page.screenshot({ path: 'e2e/shots/studio-lot-3-ready.png' });
  await view.click();
  await page.getByTestId('studio-delivery-place').click();
  await expect.poll(async () => (await draft(page))?.objects).toBe(bare + 2);
  await page.getByTestId('studio-save').or(page.getByTestId('edit-save')).first().click();
  await expect(page.getByTestId('editor')).toHaveCount(0);
  const after = (await (await page.request.get('/api/init', { headers })).json()).island as Island;
  const mine = after.objects.filter(o => o.owner === `t2_${user}`);
  expect(mine.some(o => o.assetId === 'builtin:tree_round')).toBe(true);
  const statue = mine.find(o => o.assetId.startsWith('gen:'));
  expect(statue).toBeTruthy();
  expect(statue!.x).toBeGreaterThan(lot.x);
  expect(statue!.x).toBeLessThan(lot.x + 3);
  expect(statue!.z).toBeGreaterThan(lot.y + 1);
  expect(statue!.z).toBeLessThan(lot.y + 4);
  await waitFrames(page, 40);
  await page.screenshot({ path: 'e2e/shots/studio-lot-4-saved.png' });
  expect(errors).toEqual([]);
});
