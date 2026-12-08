import { expect, test, type Page } from '@playwright/test';
import { makeDesign, openGame, placeOwnedDesign, tapGround, waitFrames } from './helpers';

/**
 * Land ownership with the real rules (land=1): a newcomer must buy land
 * first, can only build inside it, and nobody else can touch it.
 */

type Island = { revision: number; grid: { w: number; h: number; t: string }; objects: { id: string; assetId: string; x: number; z: number; owner?: string }[]; claims?: { owner: string; x0: number; y0: number; w: number; d: number }[] };
type Handle = {
  groundAt: (x: number, y: number) => { x: number; z: number } | null;
  focusLand: (rects: { x0: number; y0: number; w: number; d: number }[]) => void;
};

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

test('buy land, build only inside it, and others cannot touch it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const user = `l${Date.now() % 100000000}`;
  // Pick the actual plot before opening the editor, including the two tiles
  // that must be tree-free for the road and full-price well assertions.
  let post = '';
  let lot: { x: number; y: number } | undefined;
  for (let attempt = 0; attempt < 12 && !lot; attempt++) {
    post = `land-${Date.now()}-${attempt}`;
    const c = (await (await page.request.get('/api/init', { headers: { 'x-dev-post': post, 'x-dev-user': user } })).json()).island as Island;
    const built = c.objects.filter((o) => !/tree|bush|rock/.test(o.assetId));
    for (let ty = 4; ty < c.grid.h - 6 && !lot; ty++)
      for (let tx = 4; tx < c.grid.w - 8 && !lot; tx++) {
        if (c.objects.some(o => Math.hypot(o.x - tx - 0.5, o.z - ty - 0.5) < 1.5 ||
          Math.hypot(o.x - tx - 1.5, o.z - ty - 1.5) < 1.5)) continue;
        let ok = true;
        for (let y = ty; y < ty + 3 && ok; y++)
          for (let x = tx; x < tx + 5 && ok; x++) if (c.grid.t[y * c.grid.w + x] !== '1' || built.some((o) => Math.hypot(o.x - x - 0.5, o.z - y - 0.5) < 2.6)) ok = false;
        if (ok) lot = { x: tx, y: ty };
      }
  }
  if (!lot) throw new Error('No open 5 × 3 grass plot with clear road and well tiles.');
  const headers = { 'x-dev-post': post, 'x-dev-user': user };
  const errors = await openGame(page, `adaptive=0&quality=medium&land=1&post=${post}&user=${user}`);
  await waitFrames(page, 10);

  // The guide says what comes first, and its button leads to the Land tab.
  await expect(page.getByTestId('guide-land')).toHaveAttribute('data-state', 'current');
  await expect(page.getByTestId('guide-land')).toContainText('free');
  await page.screenshot({ path: 'e2e/shots/32-guide.png' });
  await page.getByTestId('guide-go').click();
  await expect(page.getByTestId('tool-land')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('land-value-legend')).toContainText('261+');
  const priceOverlayColors = () => page.evaluate(() => {
    const engine = (window as unknown as { __engine: { scene: { getObjectByName(name: string): {
      geometry: { attributes: { color: { array: Float32Array } } }
    } | undefined } } }).__engine;
    const rgb = engine.scene.getObjectByName('land-prices')?.geometry.attributes.color.array;
    return rgb ? new Set(rgb.filter((_, i) => i % 3 === 0)).size : 0;
  });
  await expect.poll(priceOverlayColors).toBeGreaterThan(1);
  await expect(page.getByTestId('land-owned')).toContainText('0 tiles');
  await page.evaluate(({ x, y }) => {
    (window as unknown as { __engine: Handle }).__engine.focusLand([{ x0: x, y0: y, w: 5, d: 3 }]);
  }, lot);
  await waitFrames(page, 110);
  await page.screenshot({ path: 'e2e/shots/33-land-zone-glow.png' });

  // Click the same coordinates checked by the API fixture.
  let map = await tileScreenMap(page);
  const at = (dx: number, dy: number): { sx: number; sy: number } => {
    const tile = map[`${lot.x + dx},${lot.y + dy}`];
    if (!tile) throw new Error(`The camera did not frame plot tile +${dx},+${dy}.`);
    return tile;
  };
  await page.mouse.move(at(0, 0).sx, at(0, 0).sy);
  await page.mouse.down();
  await page.mouse.move(at(1, 1).sx, at(1, 1).sy, { steps: 4 });
  await page.mouse.move(at(2, 2).sx, at(2, 2).sy, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByTestId('land-size')).toHaveText('3 × 3');
  // The first land is free.
  await expect(page.getByTestId('land-price')).toHaveText('Free');
  const tileValues = page.locator('.ed-land__values summary');
  await tileValues.click();
  await expect(page.locator('.ed-land__tile.is-free')).toHaveCount(9);
  await expect(page.locator('.ed-land__tile').first()).toContainText(/\d+/);
  await tileValues.click();
  await waitFrames(page, 20);
  await page.screenshot({ path: 'e2e/shots/34-land-quote.png' });
  await page.getByTestId('land-buy').click();
  await expect(page.getByTestId('money-pop')).toContainText('Free');

  // Bought for nothing: all 5000 Coins are left, and the editor moves on to terrain.
  await expect(page.getByTestId('tool-terrain')).toHaveAttribute('aria-selected', 'true');
  await expect.poll(priceOverlayColors).toBe(0);
  await expect(page.getByTestId('edit-money')).toContainText('5,000');
  // The camera glides to the new land and only that land stays lit.
  await waitFrames(page, 110);
  map = await tileScreenMap(page);
  await page.screenshot({ path: 'e2e/shots/34b-land-lit.png' });
  const lit = await page.evaluate(() => {
    const e = (window as unknown as { __engine: { spotState: () => { amount: number; count: number } } }).__engine;
    return e.spotState();
  });
  expect(lit.count).toBe(1);
  expect(lit.amount).toBeGreaterThan(0.6);

  // Painting outside the land does nothing...
  await page.getByTestId('terrain-3').click();
  await page.mouse.click(at(4, 1).sx, at(4, 1).sy);
  await expect(page.getByTestId('edit-undo')).toBeDisabled();
  // ...inside it works.
  await page.mouse.click(at(0, 0).sx, at(0, 0).sy);
  await expect(page.getByTestId('edit-undo')).toBeEnabled();

  // Objects: refused outside, placed inside.
  await page.getByTestId('tool-objects').click();
  await page.getByTestId('group-2').click();
  await page.getByTestId('asset-builtin:well').click();
  await page.mouse.click(at(4, 1).sx, at(4, 1).sy);
  await expect(page.getByTestId('edit-cost')).toHaveText('No cost yet');
  await page.mouse.click(at(1, 1).sx, at(1, 1).sy);
  await expect(page.getByTestId('edit-cost')).toHaveText('Cost 400');
  await waitFrames(page, 40);
  await page.screenshot({ path: 'e2e/shots/35-land-built.png' });

  // Create new asks for a spot on the island and says the draft is safe. With no spot in mind the workshop opens
  // over the draft instead: nothing is marked on the map, the unsaved well waits underneath, and the workshop says so.
  await page.getByTestId('asset-create').click();
  await expect(page.getByTestId('studio-pick')).toBeVisible();
  await expect(page.getByTestId('studio-draft-safe')).toBeVisible();
  await page.getByTestId('asset-workshop').click();
  await expect(page.getByTestId('workshop')).toBeVisible();
  await expect(page.getByTestId('workshop-draft-safe')).toBeVisible();
  await expect(page.getByTestId('workshop-size')).toHaveText('2 × 2 tiles');
  await waitFrames(page, 10);
  await page.screenshot({ path: 'e2e/shots/36-workshop-over-draft.png' });
  await page.getByTestId('workshop-close').click();
  await expect(page.getByTestId('workshop')).toHaveCount(0);
  await expect(page.getByTestId('edit-cost')).toHaveText('Cost 400');
  await expect(page.getByTestId('edit-undo')).toBeEnabled();
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);

  const after = (await (await page.request.get('/api/init', { headers })).json()) as { island: Island; wallet: { balance: number } };
  expect(after.island.claims).toHaveLength(1);
  expect(after.island.claims?.[0]).toMatchObject({ x0: lot.x, y0: lot.y, w: 3, d: 3 });
  expect(after.island.grid.t[lot.y * after.island.grid.w + lot.x]).toBe('3');
  expect(after.island.objects.find((o) => o.assetId === 'builtin:well' && o.owner)?.owner).toBe(`t2_${user}`);
  expect(after.wallet.balance).toBe(5000 - 400);

  // The well has completed the build step. Its next action inspects the area it serves.
  await expect(page.getByTestId('guide-land')).toHaveAttribute('data-state', 'done');
  await expect(page.getByTestId('guide-build')).toHaveAttribute('data-state', 'done');
  await expect(page.getByTestId('guide-reach')).toContainText('4 tiles');
  await waitFrames(page, 60);
  await page.screenshot({ path: 'e2e/shots/38-guide-next.png' });
  await page.getByTestId('guide-go').click();
  await expect(page.getByTestId('object-card')).toContainText('Well');

  // Another player's save that paints on this land is refused by the server.
  const t = after.island.grid.t;
  const k = (lot.y + 1) * after.island.grid.w + lot.x + 1;
  const forged = t.slice(0, k) + '4' + t.slice(k + 1);
  const res = await page.request.post('/api/island/save', {
    headers: { 'x-dev-post': post, 'x-dev-user': 'intruder', 'Content-Type': 'application/json' },
    data: { revision: after.island.revision, grid: { ...after.island.grid, t: forged }, objects: after.island.objects },
  });
  expect(res.status()).toBe(403);
  // And the same land cannot be bought twice.
  const again = await page.request.post('/api/land/buy', {
    headers: { 'x-dev-post': post, 'x-dev-user': 'intruder', 'Content-Type': 'application/json' },
    data: { revision: after.island.revision, x0: lot.x + 1, y0: lot.y + 1, w: 2, d: 2 },
  });
  expect(again.status()).toBe(403);
  expect(errors).toEqual([]);
});

test('land beyond the free tiles is bought with Coins, also in the middle of building', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const user = `p${Date.now() % 100000000}`;
  // Islands are random. Look through a few (by API, which is cheap) for one with a 5 x 5 block of open
  // grass and a 2 x 3 strip of grass right next to it on the east.
  let post = '';
  let island: Island | null = null;
  let lot: { x: number; y: number } | null = null;
  for (let attempt = 0; attempt < 12 && !lot; attempt++) {
    post = `pay-${Date.now()}-${attempt}`;
    const candidate = (await (await page.request.get('/api/init', { headers: { 'x-dev-post': post, 'x-dev-user': user } })).json()).island as Island;
    const structures = candidate.objects.filter((o) => !/tree|bush|rock/.test(o.assetId));
    const open = (x: number, y: number): boolean => candidate.grid.t[y * candidate.grid.w + x] === '1' && !structures.some((o) => Math.hypot(o.x - x - 0.5, o.z - y - 0.5) < 2.2);
    for (let ty = 4; ty < candidate.grid.h - 9 && !lot; ty++)
      for (let tx = 4; tx < candidate.grid.w - 11 && !lot; tx++) {
        let ok = true;
        for (let y = ty; y < ty + 5 && ok; y++) for (let x = tx; x < tx + 5 && ok; x++) if (!open(x, y)) ok = false;
        for (let y = ty; y < ty + 3 && ok; y++) for (let x = tx + 5; x < tx + 7 && ok; x++) if (!open(x, y)) ok = false;
        if (ok) lot = { x: tx, y: ty };
      }
    if (lot) island = candidate;
  }
  expect(lot, 'one of twelve islands has the open ground this test needs').not.toBeNull();
  if (!lot || !island) return;
  const headers = { 'x-dev-post': post, 'x-dev-user': user, 'Content-Type': 'application/json' };
  const errors = await openGame(page, `adaptive=0&quality=medium&land=1&post=${post}&user=${user}`);
  await waitFrames(page, 10);
  // The 25 free tiles are taken through the API; the paid piece is bought in the game.
  const free = await page.request.post('/api/land/buy', { headers, data: { revision: island.revision, x0: lot.x, y0: lot.y, w: 5, d: 5 } });
  expect(free.status()).toBe(200);
  await page.reload();
  await page.waitForFunction(() => ((window as unknown as { __engine?: { frames: number } }).__engine?.frames ?? 0) > 20);
  await page.getByTestId('tool-build').click();
  await waitFrames(page, 110);
  const map = await tileScreenMap(page);
  const at = (dx: number, dy: number): { sx: number; sy: number } => map[`${lot.x + dx},${lot.y + dy}`];
  // The camera has come to the land: the tiles this test touches are on screen.
  for (const [dx, dy] of [[1, 1], [5, 0], [6, 1], [6, 2]]) expect(at(dx, dy), `tile +${dx},+${dy} on screen`).toBeTruthy();

  // Something unsaved is on the table: a patch of sand.
  await page.getByTestId('tool-terrain').click();
  await page.getByTestId('terrain-3').click();
  await page.mouse.click(at(1, 1).sx, at(1, 1).sy);
  await expect(page.getByTestId('edit-undo')).toBeEnabled();

  // Meanwhile a neighbour buys land elsewhere on the island. This screen was loaded before that:
  // it must not stop this player from buying more.
  const neighbour = { 'x-dev-post': post, 'x-dev-user': `n${Date.now() % 100000000}`, 'Content-Type': 'application/json' };
  let elsewhere = false;
  for (let ty = 4; ty < island.grid.h - 4 && !elsewhere; ty++)
    for (let tx = 4; tx < island.grid.w - 4 && !elsewhere; tx++) {
      if (tx >= lot.x - 1 && tx <= lot.x + 8 && ty >= lot.y - 1 && ty <= lot.y + 6) continue;
      if (island.grid.t[ty * island.grid.w + tx] !== '1') continue;
      elsewhere = (await page.request.post('/api/land/buy', { headers: neighbour, data: { revision: 0, x0: tx, y0: ty, w: 1, d: 1 } })).status() === 200;
    }
  expect(elsewhere, 'the neighbour found a tile to buy').toBe(true);

  // Drag 7 × 3 across the existing deed. Only the 2 × 3 strip next door costs Coins.
  await page.getByTestId('tool-land').click();
  await page.mouse.move(at(0, 0).sx, at(0, 0).sy);
  await page.mouse.down();
  await page.mouse.move(at(6, 1).sx, at(6, 1).sy, { steps: 4 });
  await page.mouse.move(at(6, 2).sx, at(6, 2).sy, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByTestId('land-size')).toHaveText('7 × 3');
  const appraisal = await page.request.post('/api/land/quote', { headers, data: {
    revision: (await free.json()).island.revision, x0: lot.x, y0: lot.y, w: 7, d: 3,
  } });
  expect(appraisal.ok()).toBe(true);
  const { price } = await appraisal.json();
  expect(price).toBeGreaterThanOrEqual(1200);
  const quoted = price.toLocaleString('en-US');
  await expect(page.getByTestId('land-price')).toHaveText(quoted);
  const buy = page.getByTestId('land-buy');
  await expect(buy).toBeEnabled();
  await expect(buy).toContainText(quoted);
  await page.screenshot({ path: 'e2e/shots/63-land-paid.png' });
  await buy.click();
  await expect(page.getByTestId('money-pop')).toContainText('−' + quoted);
  await expect(page.getByTestId('edit-money')).toContainText((5000 - price).toLocaleString('en-US'));
  // Someone adding to their land stays on Land: the next drag marks the next piece.
  await expect(page.getByTestId('tool-land')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('land-owned')).toContainText('31 tiles');
  // What was being built is still there, and can be saved.
  await expect(page.getByTestId('edit-undo')).toBeEnabled();
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);
  const after = (await (await page.request.get('/api/init', { headers })).json()) as { island: Island; wallet: { balance: number } };
  expect(after.island.claims).toHaveLength(3);
  expect(after.island.claims?.filter((c) => c.owner !== neighbour['x-dev-user'] && !c.owner.endsWith(neighbour['x-dev-user']))).toHaveLength(2);
  expect(after.wallet.balance).toBe(5000 - price);
  expect(after.island.grid.t[(lot.y + 1) * after.island.grid.w + lot.x + 1]).toBe('3');
  expect(errors).toEqual([]);
});

test('a full piece of land is no dead end: a finished design goes on land bought next door in the middle of building', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const user = `f${Date.now() % 100000000}`;
  let post = '';
  let island: Island | null = null;
  let lot: { x: number; y: number } | null = null;
  for (let attempt = 0; attempt < 12 && !lot; attempt++) {
    post = `full-${Date.now()}-${attempt}`;
    const candidate = (await (await page.request.get('/api/init', { headers: { 'x-dev-post': post, 'x-dev-user': user } })).json()).island as Island;
    const structures = candidate.objects.filter((o) => !/tree|bush|rock/.test(o.assetId));
    const open = (x: number, y: number): boolean => candidate.grid.t[y * candidate.grid.w + x] === '1' && !structures.some((o) => Math.hypot(o.x - x - 0.5, o.z - y - 0.5) < 2.2);
    for (let ty = 4; ty < candidate.grid.h - 9 && !lot; ty++)
      for (let tx = 4; tx < candidate.grid.w - 11 && !lot; tx++) {
        let ok = true;
        for (let y = ty; y < ty + 4 && ok; y++) for (let x = tx; x < tx + 7 && ok; x++) if (!open(x, y)) ok = false;
        if (ok) lot = { x: tx, y: ty };
      }
    if (lot) island = candidate;
  }
  expect(lot, 'one of twelve islands has the open ground this test needs').not.toBeNull();
  if (!lot || !island) return;
  const headers = { 'x-dev-post': post, 'x-dev-user': user, 'Content-Type': 'application/json' };
  const errors = await openGame(page, `adaptive=0&quality=medium&land=1&post=${post}&user=${user}`);
  await waitFrames(page, 10);
  // A 4 x 4 piece of land, taken through the API.
  expect((await page.request.post('/api/land/buy', { headers, data: { revision: island.revision, x0: lot.x, y0: lot.y, w: 4, d: 4 } })).status()).toBe(200);
  await page.reload();
  await page.waitForFunction(() => ((window as unknown as { __engine?: { frames: number } }).__engine?.frames ?? 0) > 20);
  await page.getByTestId('tool-build').click();
  await waitFrames(page, 110);

  // A 4 x 4 shop made in the workshop fills the whole of it.
  const shop = await makeDesign(page, 'a souvenir shop', [4, 4]);
  expect(shop.footprint).toEqual([4, 4]);
  await page.getByTestId('workshop-place').click();
  await placeOwnedDesign(page, shop.id, lot);

  // The next piece is made while the shop waits, unsaved, in the draft.
  const fountain = await makeDesign(page, 'a stone fountain', [3, 3]);
  expect(fountain.footprint).toEqual([3, 3]);
  await page.getByTestId('workshop-place').click();
  const drafted = () => page.evaluate(() => (window as unknown as { __game: { getState(): { edit: { state: { objects: unknown[] } } } } }).__game.getState().edit.state.objects.length);
  const count = await drafted();
  // On the shop it is in the way, and right next to the land it is outside the player's land: neither takes it.
  await tapGround(page, { x0: lot.x, y0: lot.y, w: 3, d: 3 });
  await tapGround(page, { x0: lot.x + 4, y0: lot.y, w: 3, d: 3 });
  await waitFrames(page, 5);
  expect(await drafted()).toBe(count);

  // The Land tab sells the missing 3 x 3 right there, free (9 of the 25 free tiles are left), and keeps the draft.
  await page.getByTestId('tool-land').click();
  await page.evaluate(site => {
    (window as unknown as { __engine: Handle }).__engine.focusLand([site]);
  }, { x0: lot.x, y0: lot.y, w: 7, d: 4 });
  await waitFrames(page, 110);
  const map = await tileScreenMap(page);
  const at = (dx: number, dy: number): { sx: number; sy: number } => map[`${lot.x + dx},${lot.y + dy}`];
  for (const [dx, dy] of [[4, 0], [5, 1], [6, 2]]) expect(at(dx, dy), `tile +${dx},+${dy} on screen`).toBeTruthy();
  await page.mouse.move(at(4, 0).sx, at(4, 0).sy);
  await page.mouse.down();
  await page.mouse.move(at(5, 1).sx, at(5, 1).sy, { steps: 4 });
  await page.mouse.move(at(6, 2).sx, at(6, 2).sy, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByTestId('land-size')).toHaveText('3 × 3');
  await expect(page.getByTestId('land-price')).toHaveText('Free');
  await page.screenshot({ path: 'e2e/shots/64-studio-land-offer.png' });
  await page.getByTestId('land-buy').click();
  await expect(page.getByTestId('land-owned')).toContainText('25 tiles');
  expect(await drafted()).toBe(count);

  // Now the finished piece goes there, from the player's own designs.
  await placeOwnedDesign(page, fountain.id, { x: lot.x + 4, y: lot.y });
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);
  const after = (await (await page.request.get('/api/init', { headers })).json()) as { island: Island; wallet: { balance: number } };
  expect(after.island.claims).toHaveLength(2);
  expect(after.wallet.balance).toBe(5000);
  expect(after.island.objects.filter((o) => o.owner === after.island.claims?.[0].owner)).toHaveLength(2);
  expect(after.island.objects.find((o) => o.assetId === fountain.id)).toMatchObject({ x: lot.x + 5.5, z: lot.y + 1.5 });
  expect(errors).toEqual([]);
});

test('the land layer draws the whole selected lot, neighboring claims and all exposed edges', async ({ page }) => {
  await openGame(page);
  const counts = await page.evaluate(() => {
    const e = (window as unknown as { __engine: {
      setCursorTiles(tiles: [number,number][]): void;
      setLand(claims: {owner:string; x0:number; y0:number; w:number; d:number}[], viewer: string): void;
    } }).__engine;
    const points: [number,number][] = Array.from({ length:144 }, (_,i) => [i%12,Math.floor(i/12)]);
    e.setCursorTiles(points);
    const others = Array.from({ length:8 }, (_,i) => ({owner:'neighbor', x0:(i%4)*10,y0:Math.floor(i/4)*10,w:10,d:10}));
    const own = Array.from({ length:128 }, (_,i) => ({owner:'me',x0:(i%16)*2,y0:20+Math.floor(i/16)*2,w:1,d:1}));
    e.setLand([...others,...own],'me');
    const drawn = e as unknown as Record<string,{count:number}>;
    return [drawn.cursor.count, drawn.landOthers.count, drawn.landEdge.count];
  });
  expect(counts).toEqual([144,800,512]);
});
