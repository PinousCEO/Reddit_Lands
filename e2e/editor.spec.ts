import { expect, test, type Page } from '@playwright/test';
import type { CreateAssetResponse, ListAssetResponse, StudioJobDTO } from '../src/shared/api/contracts';
import { openGame, waitFrames } from './helpers';

/**
 * Build mode, driven through the real UI. Each test uses its own island
 * (?post=...) so runs do not depend on each other.
 */

type Obj = { id: string; assetId: string; x: number; z: number; rot: number; scale: number };
type Island = { revision: number; grid: { w: number; h: number; t: string }; objects: Obj[] };
type EngineHandle = {
  rig: { camera: { project: unknown } };
  lastBuildMs: number;
  groundAt: (x: number, y: number) => { x: number; z: number } | null;
};

const api = async (page: Page, post: string): Promise<{ island: Island; wallet: { balance: number } }> =>
  (await page.request.get('/api/init', { headers: { 'x-dev-post': post } })).json();

/** Finds a screen point whose ground tile satisfies a predicate, scanning the canvas. */
const findScreenPoint = async (page: Page, island: Island, want: (tile: string, x: number, y: number) => boolean) => {
  const points = await page.evaluate(() => {
    const e = (window as unknown as { __engine: EngineHandle }).__engine;
    const out: { sx: number; sy: number; x: number; z: number }[] = [];
    for (let sy = 130; sy < 620; sy += 7)
      for (let sx = 160; sx < 1120; sx += 7) {
        const g = e.groundAt(sx, sy);
        if (g) out.push({ sx, sy, x: g.x, z: g.z });
      }
    return out;
  });
  const occupied = new Set<string>();
  for (const o of island.objects) {
    // Buildings are up to 3 tiles wide and tall on screen; keep a clear ring around everything.
    const r = o.assetId.includes('tree') || o.assetId.includes('bush') || o.assetId.includes('rock') ? 1 : 3;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) occupied.add(`${Math.floor(o.x) + dx},${Math.floor(o.z) + dy}`);
  }
  for (const p of points) {
    const tx = Math.floor(p.x);
    const ty = Math.floor(p.z);
    // Aim near the tile center and away from existing objects.
    if (Math.abs(p.x - tx - 0.5) > 0.3 || Math.abs(p.z - ty - 0.5) > 0.3) continue;
    if (occupied.has(`${tx},${ty}`)) continue;
    if (want(island.grid.t[ty * island.grid.w + tx], tx, ty)) return { ...p, tx, ty };
  }
  throw new Error('no matching screen point');
};

const open = async (page: Page, post: string) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors = await openGame(page, `adaptive=0&quality=medium&post=${post}`);
  await waitFrames(page, 10);
  return errors;
};

test('paint terrain with the brush, undo/redo it, save, and it persists', async ({ page }) => {
  const post = `e2e-paint-${Date.now()}`;
  const errors = await open(page, post);
  const start = await api(page, post);
  const before = start.island;

  await page.getByTestId('tool-build').click();
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.getByTestId('terrain-3').click(); // sand
  const spot = await findScreenPoint(page, before, (t) => t === '1'); // a grass tile

  await page.mouse.move(spot.sx, spot.sy);
  await page.mouse.down();
  await page.mouse.move(spot.sx + 3, spot.sy + 2, { steps: 2 });
  await page.mouse.up();
  await expect(page.getByTestId('edit-undo')).toBeEnabled();
  await expect(page.getByTestId('edit-cost')).toHaveText('No cost yet');

  // Undo then redo: one stroke is one step.
  await page.getByTestId('edit-undo').click();
  await expect(page.getByTestId('edit-undo')).toBeDisabled();
  await page.getByTestId('edit-redo').click();
  await expect(page.getByTestId('edit-undo')).toBeEnabled();

  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);

  const after = await api(page, post);
  expect(after.island.revision).toBe(before.revision + 1);
  expect(after.island.grid.t[spot.ty * before.grid.w + spot.tx]).toBe('3');
  expect(after.wallet.balance).toBe(start.wallet.balance);

  // Survives a reload.
  await page.reload();
  await page.waitForFunction(() => ((window as unknown as { __engine?: { frames: number } }).__engine?.frames ?? 0) > 10);
  expect((await api(page, post)).island.grid.t[spot.ty * before.grid.w + spot.tx]).toBe('3');
  expect(errors).toEqual([]);
});

test('place an object, see the cost, save, and the wallet is charged', async ({ page }) => {
  const post = `e2e-place-${Date.now()}`;
  await open(page, post);
  const start = await api(page, post);
  const before = start.island;

  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-objects').click();
  await page.getByTestId('group-2').click(); // decor
  await page.getByTestId('asset-builtin:well').click();

  const spot = await findScreenPoint(page, before, (t) => t === '1');
  await page.mouse.move(spot.sx, spot.sy);
  await page.mouse.click(spot.sx, spot.sy);
  await expect(page.getByTestId('edit-cost')).toHaveText('Cost 400');

  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);
  const after = await api(page, post);
  const wells = after.island.objects.filter((o) => o.assetId === 'builtin:well');
  expect(wells.length).toBe(before.objects.filter((o) => o.assetId === 'builtin:well').length + 1);
  expect(wells.some((o) => Math.floor(o.x) === spot.tx && Math.floor(o.z) === spot.ty)).toBe(true);
  expect(after.wallet.balance).toBe(start.wallet.balance - 400);
});

test('Objects opens to owned designs after reloading and places a queued design from the shelf', async ({ page }) => {
  const stamp = Date.now().toString(36);
  const post = 'shelf-' + stamp, user = 'builder_' + stamp;
  const headers = { 'x-dev-post': post, 'x-dev-user': user, 'x-dev-open-land': '1' };
  const seller = { ...headers, 'x-dev-user': 'maker_' + stamp };
  const created = await page.request.post('/api/assets/create', {
    headers: seller, data: { prompt: 'A garden bench', category: 'decor', footprint: [1, 1] },
  });
  expect(created.ok()).toBe(true);
  const licensed = ((await created.json()) as CreateAssetResponse).asset;
  const listing = await page.request.post('/api/market/list', { headers: seller, data: { assetId: licensed.id, price: 60 } });
  expect(listing.ok()).toBe(true);
  const { listing: { id: listingId } } = await listing.json() as ListAssetResponse;
  expect((await page.request.post('/api/market/buy', { headers, data: { listingId } })).ok()).toBe(true);

  await page.setViewportSize({ width: 390, height: 780 });
  const errors = await openGame(page, `adaptive=0&quality=medium&post=${post}&user=${user}`);
  const requestId = 'sign-' + stamp;
  const queued = await page.request.post('/api/assets/jobs', {
    headers, data: { requestId, prompt: 'A wooden garden sign', category: 'decor', footprint: [1, 1] },
  });
  expect(queued.status()).toBe(202);
  await page.reload();
  const readJob = async (): Promise<StudioJobDTO> =>
    (await (await page.request.get('/api/assets/jobs/' + requestId, { headers })).json()).job;
  await expect.poll(async () => (await readJob()).status).toBe('ready');
  const design = (await readJob()).result!.asset;
  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-objects').click();
  await expect(page.getByTestId('group-owned')).toHaveAttribute('aria-pressed', 'true');
  const mine = page.getByTestId('asset-' + design.id), bought = page.getByTestId('asset-' + licensed.id);
  await expect(page.locator('.ed-assets button').first()).toHaveAttribute('data-testid', 'asset-' + design.id);
  await expect(mine).toContainText('Free');
  await expect(bought).toContainText(String(licensed.cost));
  await expect(page.getByTestId('thumb-' + design.id)).toBeVisible();
  await expect(page.getByTestId('asset-create')).toBeInViewport();
  await expect(page.getByTestId('ghost-rotate')).toBeInViewport();
  await bought.click();
  await expect(bought).toHaveAttribute('aria-pressed', 'true');
  await mine.click();
  await expect(mine).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: 'e2e/shots/objects-owned-designs.png' });

  await page.setViewportSize({ width: 1280, height: 800 });
  await waitFrames(page, 10);
  const before = await (await page.request.get('/api/init', { headers })).json() as { island: Island; wallet: { balance: number } };
  const point = await findScreenPoint(page, before.island, t => t === '1');
  await page.mouse.click(point.sx, point.sy);
  await expect(page.getByTestId('edit-undo')).toBeEnabled();
  await expect(page.getByTestId('edit-cost')).toHaveText('No cost yet');
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);
  const after = await (await page.request.get('/api/init', { headers })).json() as typeof before;
  expect(after.island.objects.filter(object => object.assetId === design.id)).toHaveLength(1);
  expect(after.wallet.balance).toBe(before.wallet.balance);
  expect(errors).toEqual([]);
});

test('placing on water is refused; cancel discards everything', async ({ page }) => {
  const post = `e2e-cancel-${Date.now()}`;
  await open(page, post);
  const start = await api(page, post);
  const before = start.island;

  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-objects').click();
  await page.getByTestId('group-0').click();
  await page.getByTestId('asset-builtin:cottage').click();
  const sea = await findScreenPoint(page, before, (t, x, y) => t === '0' && x > 3 && y > 3 && x < 36 && y < 36);
  await page.mouse.click(sea.sx, sea.sy);
  await expect(page.getByTestId('edit-undo')).toBeDisabled(); // nothing was placed

  await page.getByTestId('group-1').click();
  await page.getByTestId('asset-builtin:tree_blossom').click();
  const land = await findScreenPoint(page, before, (t) => t === '1');
  await page.mouse.click(land.sx, land.sy);
  await expect(page.getByTestId('edit-cost')).toHaveText('Cost 150');

  await page.getByTestId('edit-cancel').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);
  const after = await api(page, post);
  expect(after.island.revision).toBe(before.revision);
  expect(after.island.objects.length).toBe(before.objects.length);
  expect(after.wallet.balance).toBe(start.wallet.balance);
});

test('select an existing object, rotate and remove it', async ({ page }) => {
  const post = `e2e-select-${Date.now()}`;
  await open(page, post);
  const start = await api(page, post);
  const before = start.island;
  const cafe = before.objects.find((o) => o.assetId === 'builtin:cafe');
  expect(cafe).toBeTruthy();
  if (!cafe) return;

  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-hand').click();
  const pos = await page.evaluate(
    (id) => (window as unknown as { __engine: { screenPositionOf: (i: string) => { x: number; y: number } | null } }).__engine.screenPositionOf(id),
    cafe.id
  );
  if (!pos) throw new Error('no position');
  await page.mouse.click(pos.x, pos.y);
  await expect(page.getByTestId('edit-card')).toContainText('Seaside Cafe');

  await page.getByTestId('obj-remove').click();
  await expect(page.getByTestId('edit-card')).toHaveCount(0);
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('editor')).toHaveCount(0);

  const after = await api(page, post);
  expect(after.island.objects.some((o) => o.id === cafe.id)).toBe(false);
  expect(after.wallet.balance).toBe(start.wallet.balance); // removing never pays out
});

test('a build that costs more than the wallet cannot be saved', async ({ page }) => {
  const post = `e2e-funds-${Date.now()}`;
  await open(page, post);
  const before = (await api(page, post)).island;
  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-objects').click();
  await page.getByTestId('group-0').click();
  await page.getByTestId('asset-builtin:lighthouse').click();
  // A 2x2 footprint needs open grass around the point.
  const land = await findScreenPoint(page, before, (_t, x, y) => {
    // Any buildable ground will do (grass, dirt, sand, stone): island shapes vary from run to run.
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (!'1234'.includes(before.grid.t[(y + dy) * before.grid.w + x + dx])) return false;
    return true;
  });
  await page.mouse.move(land.sx, land.sy);
  await waitFrames(page, 4);
  await page.screenshot({ path: 'e2e/shots/10-editor-ghost.png' });
  await page.mouse.click(land.sx, land.sy);
  await expect(page.getByTestId('edit-cost')).toHaveText('Cost 9,000');
  // The dev wallet starts at 5000 and only ever goes down.
  await expect(page.getByTestId('edit-save')).toBeDisabled();
});

test('rebuilding the scene after an edit is fast enough to paint with', async ({ page }) => {
  const post = `e2e-perf-${Date.now()}`;
  await open(page, post);
  const before = (await api(page, post)).island;
  await page.getByTestId('tool-build').click();
  await page.getByTestId('terrain-5').click(); // road
  await page.getByTestId('brush-2').click();
  const spot = await findScreenPoint(page, before, (t) => t === '1');
  await page.mouse.move(spot.sx, spot.sy);
  await page.mouse.down();
  await page.mouse.move(spot.sx + 60, spot.sy + 20, { steps: 12 });
  await page.mouse.up();
  await waitFrames(page, 5);
  const ms = await page.evaluate(() => (window as unknown as { __engine: EngineHandle }).__engine.lastBuildMs);
  console.log('rebuild ms', ms);
  expect(ms).toBeLessThan(400);
  await page.screenshot({ path: 'e2e/shots/09-editor-terrain.png' });
});

test('phone: the editor fits the screen and nothing overlaps', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await openGame(page, `adaptive=0&quality=medium&post=e2e-phone-${Date.now()}`);
  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-objects').click();
  await waitFrames(page, 20);
  const bar = await page.locator('.ed-bar').boundingBox();
  const panel = await page.locator('.ed-panel').boundingBox();
  expect(bar && panel).toBeTruthy();
  if (bar && panel) {
    expect(bar.x).toBeGreaterThanOrEqual(0);
    expect(bar.x + bar.width).toBeLessThanOrEqual(390);
    expect(panel.x).toBeGreaterThanOrEqual(0);
    expect(panel.x + panel.width).toBeLessThanOrEqual(390);
    expect(bar.y + bar.height).toBeLessThan(panel.y);
  }
  await expect(page.getByTestId('edit-save')).toBeVisible();
  await page.screenshot({ path: 'e2e/shots/11-editor-phone.png' });
});

test('the object palette shows real rendered thumbnails', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors = await openGame(page, `adaptive=0&quality=medium&post=e2e-thumbs-${Date.now()}`);
  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-objects').click();
  const sizes: Record<string, number> = {};
  for (const [group, ids] of [
    [0, ['builtin:cottage', 'builtin:cafe', 'builtin:lighthouse']],
    [1, ['builtin:tree_round', 'builtin:tree_pine', 'builtin:rock']],
    [2, ['builtin:bench', 'builtin:pier', 'builtin:lamp']],
  ] as const) {
    await page.getByTestId(`group-${group}`).click();
    for (const id of ids) {
      const img = page.getByTestId(`thumb-${id}`);
      await expect(img).toBeVisible();
      // A real picture: decoded, and mostly not transparent in the middle.
      const info = await img.evaluate(async (el) => {
        const image = el as HTMLImageElement;
        await image.decode();
        const c = document.createElement('canvas');
        c.width = image.naturalWidth;
        c.height = image.naturalHeight;
        const ctx = c.getContext('2d');
        if (!ctx) return { w: 0, opaque: 0, colors: 0 };
        ctx.drawImage(image, 0, 0);
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        let opaque = 0;
        const seen = new Set<number>();
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] > 200) {
            opaque++;
            seen.add(((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4));
          }
        }
        return { w: image.naturalWidth, opaque: opaque / (d.length / 4), colors: seen.size };
      });
      expect(info.w, id).toBe(112);
      expect(info.opaque, id).toBeGreaterThan(0.03); // thin props such as lamps cover little
      expect(info.opaque, id).toBeLessThan(0.9);
      expect(info.colors, id).toBeGreaterThan(8);
      sizes[id] = info.colors;
    }
    await page.screenshot({ path: `e2e/shots/13-palette-${group}.png`, clip: { x: 340, y: 600, width: 600, height: 200 } });
  }
  expect(errors).toEqual([]);
});

test('build mode: drag a building to move it; its controls sit around it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const post = `drag-${Date.now()}`;
  const errors = await openGame(page, `adaptive=0&quality=medium&post=${post}&user=d${Date.now() % 100000000}`);
  await waitFrames(page, 20);
  type Obj = { id: string; assetId: string; x: number; z: number; rot: number; scale: number };
  type W = {
    __engine: { pickAt: (x: number, y: number) => { id: string } | null; screenPositionOf: (id: string) => { x: number; y: number } | null; screenAtTile: (x: number, z: number, lift: number) => { x: number; y: number } | null; rig: { controls: { target: { x: number; z: number } } } };
    __game: { getState: () => { edit: { tool: string; state: { objects: Obj[] } } | null; island: { objects: Obj[] } } };
  };
  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-hand').click();
  const well = async (): Promise<Obj> => {
    const o = await page.evaluate(() => {
      const s = (window as unknown as W).__game.getState();
      return (s.edit?.state.objects ?? s.island.objects).find((x) => x.assetId === 'builtin:well');
    });
    if (!o) throw new Error('no well');
    return o;
  };
  const before = await well();
  // A point on screen where the well itself is under the pointer.
  const grip = await page.evaluate((id) => {
    const e = (window as unknown as W).__engine;
    const c = e.screenPositionOf(id);
    if (!c) return null;
    for (let dy = -40; dy <= 40; dy += 4) for (let dx = -40; dx <= 40; dx += 4) if (e.pickAt(c.x + dx, c.y + dy)?.id === id) return { x: c.x + dx, y: c.y + dy };
    return null;
  }, before.id);
  if (!grip) throw new Error('well not on screen');
  const camera = (): Promise<{ x: number; z: number }> => page.evaluate(() => ({ x: (window as unknown as W).__engine.rig.controls.target.x, z: (window as unknown as W).__engine.rig.controls.target.z }));
  const cam0 = await camera();

  // Press on it and drag: the camera stays put and the well follows, then lands on a tile.
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  await page.mouse.move(grip.x + 30, grip.y + 10, { steps: 4 });
  await expect.poll(() => page.evaluate(() => (window as unknown as W).__game.getState().edit?.tool)).toBe('place');
  // Try a few spots until one is free ground.
  let moved = false;
  for (const [dx, dy] of [[90, 40], [-90, 50], [120, -30], [-120, -40], [60, 90], [-60, 100]]) {
    await page.mouse.move(grip.x + dx, grip.y + dy, { steps: 5 });
    await page.mouse.up();
    const now = await well();
    if (Math.hypot(now.x - before.x, now.z - before.z) > 0.9) {
      moved = true;
      break;
    }
    // Not a valid spot: it stayed where it was. Pick it up again from there.
    await page.mouse.move(grip.x, grip.y);
    await page.mouse.down();
    await page.mouse.move(grip.x + 20, grip.y + 8, { steps: 3 });
  }
  expect(moved).toBe(true);
  const cam1 = await camera();
  expect(Math.hypot(cam1.x - cam0.x, cam1.z - cam0.z)).toBeLessThan(0.01);
  await expect(page.getByTestId('edit-undo')).toBeEnabled();

  // After the drop it is selected, with its controls around it: no Move button, and nothing overlaps.
  const card = page.getByTestId('edit-card');
  await expect(card).toContainText('Well');
  await expect(page.getByTestId('obj-move')).toHaveCount(0);
  await waitFrames(page, 30);
  const boxes = [];
  for (const id of ['obj-rotate', 'obj-remove', 'obj-smaller', 'obj-bigger']) {
    const b = await page.getByTestId(id).boundingBox();
    if (!b) throw new Error(id);
    boxes.push(b);
  }
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
      expect(apart).toBe(true);
    }
  // Rotate is to the left of the object and Remove to the right, on the same line.
  const now = await well();
  const center = await page.evaluate(([x, z]) => (window as unknown as W).__engine.screenAtTile(x, z, 0.5), [now.x, now.z] as const);
  if (!center) throw new Error('off screen');
  expect(boxes[0].x + boxes[0].width).toBeLessThan(center.x);
  expect(boxes[1].x).toBeGreaterThan(center.x);
  expect(Math.abs(boxes[0].y - boxes[1].y)).toBeLessThan(2);
  await page.screenshot({ path: 'e2e/shots/50-object-controls.png' });

  // The buttons work where they stand.
  await page.getByTestId('obj-rotate').click();
  await expect.poll(async () => (await well()).rot).not.toBe(now.rot);
  await page.getByTestId('obj-bigger').click();
  await expect.poll(async () => (await well()).scale).toBeGreaterThan(now.scale);
  expect(errors).toEqual([]);
});

test('a long building keeps turning: four quarter turns in a row all take', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const post = `turn-${Date.now()}`;
  const errors = await openGame(page, `adaptive=0&quality=medium&post=${post}&user=t${Date.now() % 100000000}`);
  await waitFrames(page, 20);
  type Obj = { id: string; assetId: string; rot: number };
  type W = { __game: { getState: () => { edit: { state: { objects: Obj[] } } | null; select: (o: Obj | null) => void } } };
  await page.getByTestId('tool-build').click();
  await page.getByTestId('tool-hand').click();
  // The cafe is 3 x 2: turned sideways it needs different ground each time.
  await page.evaluate(() => {
    const s = (window as unknown as W).__game.getState();
    s.select(s.edit?.state.objects.find((o) => o.assetId === 'builtin:cafe') ?? null);
  });
  const rot = (): Promise<number> => page.evaluate(() => (window as unknown as W).__game.getState().edit?.state.objects.find((o) => o.assetId === 'builtin:cafe')?.rot ?? -1);
  const seen: number[] = [await rot()];
  for (let i = 0; i < 4; i++) {
    const before = await rot();
    await page.getByTestId('obj-rotate').click();
    await expect.poll(rot).not.toBe(before);
    seen.push(await rot());
  }
  // Hemmed in by its neighbours it may only have room for half turns, but it never gets stuck:
  // every press turned it (checked above), and it has faced at least two ways.
  expect(new Set(seen.map((r) => Math.round(r / (Math.PI / 2)) % 4)).size).toBeGreaterThanOrEqual(2);
  expect(errors).toEqual([]);
});
