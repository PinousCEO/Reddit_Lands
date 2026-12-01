import { expect, test, type Page } from '@playwright/test';
import { openGame, waitFrames } from './helpers';

/**
 * Things pinned to the island: whose land is whose, what was just paid and
 * where, chimney smoke, and the guide on a phone.
 */

type Island = { revision: number; grid: { w: number; h: number; t: string }; objects: { id: string; assetId: string; x: number; z: number; owner?: string }[] };
type Handle = {
  groundAt: (x: number, y: number) => { x: number; z: number } | null;
  smokeEmitters: () => number;
  focusObject: (id: string) => void;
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

test('land shows its owner, and what is paid floats above where it was spent', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const post = `own-${Date.now()}`;
  const user = `o${Date.now() % 100000000}`;
  const neighbor = `n${Date.now() % 100000000}`;
  const query = `adaptive=0&quality=medium&land=1&post=${post}&user=${user}`;
  const errors = await openGame(page, query);
  await waitFrames(page, 10);
  const island = (await (await page.request.get('/api/init', { headers: { 'x-dev-post': post, 'x-dev-user': user } })).json()).island as Island;

  // A 5 x 3 strip of open grass: 3 x 3 for this player, 2 x 3 next to it for a neighbour.
  let map = await tileScreenMap(page);
  const structures = island.objects.filter((o) => !/tree|bush|rock/.test(o.assetId));
  let lot: { x: number; y: number } | null = null;
  for (const key of Object.keys(map)) {
    const [tx, ty] = key.split(',').map(Number);
    let ok = tx > 3 && ty > 3;
    for (let y = ty; y < ty + 3 && ok; y++)
      for (let x = tx; x < tx + 5 && ok; x++) {
        if (island.grid.t[y * island.grid.w + x] !== '1' || !map[`${x},${y}`]) ok = false;
        if (structures.some((o) => Math.hypot(o.x - x - 0.5, o.z - y - 0.5) < 2.6)) ok = false;
      }
    if (ok) {
      lot = { x: tx, y: ty };
      break;
    }
  }
  expect(lot).not.toBeNull();
  if (!lot) return;
  const buy = async (who: string, revision: number, x0: number, w: number): Promise<number> => {
    const res = await page.request.post('/api/land/buy', {
      headers: { 'x-dev-post': post, 'x-dev-user': who, 'Content-Type': 'application/json' },
      data: { revision, x0, y0: lot.y, w, d: 3 },
    });
    expect(res.status()).toBe(200);
    return ((await res.json()) as { island: Island }).island.revision;
  };
  const rev = await buy(neighbor, island.revision, lot.x + 3, 2);
  await buy(user, rev, lot.x, 3);
  await page.reload();
  await page.waitForFunction(() => ((window as unknown as { __engine?: { frames: number } }).__engine?.frames ?? 0) > 20);

  // Build mode: both pieces of land carry a name tag.
  await page.getByTestId('guide-go').click();
  // Name tags belong to the Land tab; while building they stay out of the way.
  await expect(page.getByTestId('land-tag-mine')).toHaveCount(0);
  await page.getByTestId('tool-land').click();
  await expect(page.getByTestId('land-tag-mine')).toHaveText('Your land');
  await expect(page.getByTestId('land-tag-other')).toHaveText(`u/${neighbor}`);
  await waitFrames(page, 110);
  map = await tileScreenMap(page);
  const at = (dx: number, dy: number): { sx: number; sy: number } => map[`${lot.x + dx},${lot.y + dy}`];
  await page.screenshot({ path: 'e2e/shots/40-land-owners.png' });

  // Trying to buy the neighbour's land says whose it is.
  await page.getByTestId('tool-land').click();
  await page.mouse.move(at(3, 0).sx, at(3, 0).sy);
  await page.mouse.down();
  await page.mouse.move(at(4, 1).sx, at(4, 1).sy, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId('land-note')).toHaveText(`That land belongs to u/${neighbor}.`);
  await expect(page.getByTestId('land-buy')).toBeDisabled();

  // Build a well on my land and save: the 40 Coins show above it.
  await page.getByTestId('tool-objects').click();
  await page.getByTestId('group-2').click();
  await page.getByTestId('asset-builtin:well').click();
  await page.mouse.click(at(1, 1).sx, at(1, 1).sy);
  // A well is 40; if a tree happened to stand on that tile, clearing it lowers the bill. Read what is shown.
  await expect(page.getByTestId('edit-cost')).toHaveText(/^Cost \d+$/);
  const bill = Number((await page.getByTestId('edit-cost').innerText()).replace(/[^0-9]/g, ''));
  expect(bill).toBeGreaterThan(0);
  expect(bill).toBeLessThanOrEqual(400);
  await page.getByTestId('edit-save').click();
  const pop = page.getByTestId('money-pop');
  await expect(pop).toBeVisible();
  await expect(pop).toContainText(`−${bill}`);
  await expect(pop).toContainText('building');
  await page.waitForTimeout(450);
  await page.screenshot({ path: 'e2e/shots/41-spend-pop.png' });
  // It sits over the island near where the well went, not in a corner.
  const box = await pop.boundingBox();
  expect(box).not.toBeNull();
  if (box) {
    expect(box.x).toBeGreaterThan(200);
    expect(box.x).toBeLessThan(1080);
  }
  await expect(page.getByTestId('purse-coins')).toHaveText((5000 - bill).toLocaleString('en-US'));
  await expect(pop).toHaveCount(0, { timeout: 6000 });

  // Tap the well where it stands on my land: its buttons appear around it. Nothing jumps to the Market, and
  // turning it does not need build mode.
  type Picked = { id: string; assetId: string; rot: number; scale: number; owner?: string };
  type GameHandle = { getState: () => { island: { objects: Picked[] }; marketTab: string | null; selected: Picked | null } };
  const well = await page.evaluate(() => (window as unknown as { __game: GameHandle }).__game.getState()// The village has a well of its own: the one just built is the one with an owner.
    .island.objects.find((o) => o.assetId === 'builtin:well' && o.owner !== undefined));
  if (!well) throw new Error('the well was not saved');
  const spot = await page.evaluate((id) => {
    const e = (window as unknown as { __engine: { screenPositionOf: (id: string) => { x: number; y: number } | null; pickAt: (x: number, y: number) => { id: string } | null } }).__engine;
    const c = e.screenPositionOf(id);
    if (!c) return null;
    const on = (x: number, y: number): boolean => e.pickAt(x, y)?.id === id;
    // Well inside it, not on its outline: the outline moves while the selected object pulses.
    for (const margin of [8, 5, 3, 0]) for (let dy = -40; dy <= 40; dy += 4) for (let dx = -40; dx <= 40; dx += 4) {
      const x = c.x + dx, y = c.y + dy;
      if (on(x, y) && on(x - margin, y) && on(x + margin, y) && on(x, y - margin) && on(x, y + margin)) return { x, y };
    }
    return null;
  }, well.id);
  if (!spot) throw new Error('well not on screen');
  await page.mouse.click(spot.x, spot.y);
  await expect(page.getByTestId('act-name')).toBeVisible();
  await expect(page.getByTestId('market')).toHaveCount(0);
  await expect(page.getByTestId('object-card')).toHaveCount(0);
  await expect(page.getByTestId('act-name')).toContainText('Well');
  // What it does for the island is drawn on the island: a ring at the distance it reaches.
  await expect(page.getByTestId('reach-label')).toContainText('Reaches 4 tiles');
  await expect(page.getByTestId('district-open')).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'e2e/shots/76-object-actions.png' });
  await page.getByTestId('act-rotate').click();
  await expect.poll(() => page.evaluate((id) => (window as unknown as { __game: GameHandle }).__game.getState().island.objects.find((o) => o.id === id)?.rot, well.id)).not.toBe(well.rot);
  await expect(page.getByTestId('editor')).toHaveCount(0);
  // It stays selected, so it can be turned or resized again straight away.
  await expect(page.getByTestId('act-name')).toBeVisible();
  await page.getByTestId('act-bigger').click();
  await expect.poll(() => page.evaluate((id) => (window as unknown as { __game: GameHandle }).__game.getState().island.objects.find((o) => o.id === id)?.scale, well.id)).toBeGreaterThan(well.scale);
  // Moving needs no button: the selected thing is dragged to its new place, and that is saved too.
  await expect(page.getByTestId('act-move')).toHaveCount(0);
  await expect(page.getByTestId('act-sale-tag')).toHaveText('Not for sale');
  // A press is not taken while the last change is still being saved, as for a player's hand.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __game: { getState: () => { quick: boolean } } }).__game.getState().quick)).toBe(false);
  const now = await page.evaluate((id) => (window as unknown as { __game: GameHandle }).__game.getState().island.objects.find((o) => o.id === id) as unknown as { x: number; z: number }, well.id);
  const hold = await page.evaluate((id) => {
    const e = (window as unknown as { __engine: { screenPositionOf: (id: string) => { x: number; y: number } | null; pickAt: (x: number, y: number) => { id: string } | null } }).__engine;
    const c = e.screenPositionOf(id);
    if (!c) return null;
    const on = (x: number, y: number): boolean => e.pickAt(x, y)?.id === id;
    // Well inside it, not on its outline: the outline moves while the selected object pulses.
    for (const margin of [8, 5, 3, 0]) for (let dy = -40; dy <= 40; dy += 4) for (let dx = -40; dx <= 40; dx += 4) {
      const x = c.x + dx, y = c.y + dy;
      if (on(x, y) && on(x - margin, y) && on(x + margin, y) && on(x, y - margin) && on(x, y + margin)) return { x, y };
    }
    return null;
  }, well.id);
  const drop = await page.evaluate(([x, z]) => (window as unknown as { __engine: { screenAtTile: (x: number, z: number, lift: number) => { x: number; y: number } | null } }).__engine.screenAtTile(x, z, 0), [now.x + 1, now.z]);
  if (!hold || !drop) throw new Error('well or its new place is not on screen');
  await page.mouse.move(hold.x, hold.y);
  await page.mouse.down();
  await page.mouse.move((hold.x + drop.x) / 2, (hold.y + drop.y) / 2, { steps: 5 });
  await page.mouse.move(drop.x, drop.y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate((id) => ((window as unknown as { __game: GameHandle }).__game.getState().island.objects.find((o) => o.id === id) as unknown as { x: number }).x, well.id)).toBe(now.x + 1);
  await expect(page.getByTestId('editor')).toHaveCount(0);
  await expect(page.getByTestId('act-name')).toBeVisible();
  // The details are one tap away, and say what the thing is for.
  await page.getByTestId('act-info').click();
  await expect(page.getByTestId('card-use')).toContainText('Water');
  expect(errors).toEqual([]);
});

test('chimneys smoke', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors = await openGame(page, 'adaptive=0&quality=high');
  const island = (await (await page.request.get('/api/init')).json()).island as Island;
  const emitters = await page.evaluate(() => (window as unknown as { __engine: Handle }).__engine.smokeEmitters());
  expect(emitters).toBeGreaterThan(0);
  // The fountain throws water.
  expect(await page.evaluate(() => (window as unknown as { __engine: { sprayEmitters: () => number } }).__engine.sprayEmitters())).toBe(1);
  const house = island.objects.find((o) => o.assetId === 'builtin:cottage') ?? island.objects.find((o) => o.assetId === 'builtin:bakery');
  if (!house) throw new Error('no house');
  await page.evaluate((id) => (window as unknown as { __engine: Handle }).__engine.focusObject(id), house.id);
  await waitFrames(page, 120);
  await page.screenshot({ path: 'e2e/shots/42-smoke.png' });
  // The fountain's water, close up.
  const fountain = island.objects.find((o) => o.assetId === 'builtin:fountain');
  if (!fountain) throw new Error('no fountain');
  await page.evaluate((id) => (window as unknown as { __engine: Handle }).__engine.focusObject(id), fountain.id);
  // Let the camera arrive first, then zoom in on the middle of the screen where the fountain now is.
  await waitFrames(page, 130);
  await page.mouse.move(640, 400);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -240);
  await waitFrames(page, 90);
  await page.screenshot({ path: 'e2e/shots/60-fountain.png' });
  expect(errors).toEqual([]);
});

test('phone: the guide does not cover the dock or the purse', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const post = `ph-${Date.now()}`;
  const errors = await openGame(page, `adaptive=0&quality=low&land=1&post=${post}&user=ph${Date.now() % 1000000}`);
  await waitFrames(page, 20);
  // Folded to one line at first, so the island stays visible.
  const pill = page.getByTestId('guide-open');
  await expect(pill).toContainText('Claim your land');
  // The island's numbers sit just above the dock and clear of everything else.
  const stats = await page.getByTestId('island-stats').boundingBox();
  const dockTop = await page.getByTestId('tool-build').boundingBox();
  const pillBox = await pill.boundingBox();
  if (!stats || !dockTop || !pillBox) throw new Error('missing layout');
  expect(stats.y + stats.height).toBeLessThanOrEqual(dockTop.y);
  expect(stats.y).toBeGreaterThan(pillBox.y + pillBox.height);
  expect(stats.x).toBeGreaterThanOrEqual(0);
  expect(stats.x + stats.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: 'e2e/shots/43-guide-phone.png' });
  await pill.click();
  const guide = await page.getByTestId('guide').boundingBox();
  const dock = await page.getByTestId('tool-build').boundingBox();
  const purse = await page.getByTestId('purse').boundingBox();
  if (!guide || !dock || !purse) throw new Error('missing layout');
  expect(guide.y + guide.height).toBeLessThan(dock.y);
  expect(guide.y).toBeGreaterThanOrEqual(purse.y + purse.height);
  expect(guide.x + guide.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: 'e2e/shots/44-guide-phone-open.png' });
  expect(errors).toEqual([]);
});
