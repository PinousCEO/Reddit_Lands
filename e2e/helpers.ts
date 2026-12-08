import { expect, type Page } from '@playwright/test';

export type Stats = { fps: number; drawCalls: number; triangles: number; pixelRatio: number; tufts: number; quality: string };

type EngineHandle = {
  frames: number;
  getStats: () => Stats;
  setMood: (mood: string, seconds?: number) => void;
};

/** Opens the game and waits until the engine has rendered real frames. */
export const openGame = async (page: Page, query = 'adaptive=0&quality=high', path = '/game.html'): Promise<string[]> => {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  // Older tests build anywhere; tests about land opt in to the real rules with land=1.
  // Light is held at midday unless a test asks for the running clock (time=auto).
  const timed = query.includes('time=') ? query.replace('time=auto', 'time=') : `${query}&time=day`;
  const full = timed.includes('land=1') ? timed : `${timed}&openland=1`;
  await page.goto(`${path}?${full}`);
  await page.waitForFunction(() => ((window as unknown as { __engine?: { frames: number } }).__engine?.frames ?? 0) > 20, undefined, {
    timeout: 60_000,
  });
  await page.getByTestId('island-entry').waitFor({ state: 'hidden' });
  const skip = page.getByTestId('welcome-skip');
  if (!query.includes('welcome=1') && await skip.isVisible()) await skip.click();
  return errors;
};

/** Opens the feed view: a drawn title screen with the way in. It has no 3D engine to wait for. */
export const openSplash = async (page: Page, query = ''): Promise<string[]> => {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`/splash.html?${query}`);
  await page.getByTestId('enter').waitFor({ timeout: 60_000 });
  return errors;
};

/* ---------- Studio workshop ---------- */

type Rect = { x0: number; y0: number; w: number; d: number };
type Spot = { x: number; y: number };
type IslandLike = { grid: { w: number; h: number; t: string; fishingCourt?: Rect }; objects: { assetId: string; x: number; z: number }[] };
export type MadeDesign = { id: string; name: string; prompt: string; footprint: [number, number]; category: string; community?: string; onWater?: boolean; visualReview?: unknown };
type GameState = {
  edit: { tool: string; assetId: string | null; turns: number; state: { objects: { id: string; assetId: string; x: number; z: number }[] } } | null;
  customAssets: MadeDesign[];
  studioJob: { status: string; prompt: string; createdAt?: number; result?: { asset: MadeDesign } } | null;
  studioDone: { status: string; prompt: string; createdAt?: number; result?: { asset: MadeDesign } }[];
};
type WorkshopEngine = {
  focusLand(rects: Rect[]): void;
  screenAtTile(x: number, z: number): { x: number; y: number } | null;
};

/** Reads part of the game store. `pick` runs in the page, so it must not use anything from the test's scope. */
export const gameState = <T>(page: Page, pick: (s: GameState) => T): Promise<T> =>
  page.evaluate(`(${pick.toString()})(window.__game.getState())`) as Promise<T>;

/** Opens the Studio workshop the way a player does: Build → Objects → Create new → Design it by size, or Market → Create. */
export const openWorkshop = async (page: Page, from: 'build' | 'market' = 'build'): Promise<void> => {
  if (from === 'market') {
    await page.getByTestId('tool-market').click();
    await page.getByTestId('market-tab-create').click();
    await page.getByTestId('choose-lot').click();
    await expect(page.getByTestId('market')).toHaveCount(0);
  } else {
    if (!(await page.getByTestId('editor').isVisible())) await page.getByTestId('tool-build').click();
    await page.getByTestId('tool-objects').click();
    // Create new marks a spot on the island first; from there the workshop designs a piece by size alone.
    await page.getByTestId('asset-create').click();
    await page.getByTestId('asset-workshop').click();
  }
  await expect(page.getByTestId('workshop')).toBeVisible();
};

const sizeOnMat = async (page: Page): Promise<[number, number]> => {
  const [, w, d] = (await page.getByTestId('workshop-size').innerText()).match(/(\d+)\s*×\s*(\d+)/) ?? [];
  return [Number(w), Number(d)];
};

/** Sets the size on the workshop's isometric board: with the arrow keys, or by dragging out from its far corner like a finger would. */
export const setWorkshopSize = async (page: Page, w: number, d: number, how: 'keys' | 'drag' = 'keys'): Promise<void> => {
  const mat = page.getByTestId('workshop-mat');
  if (how === 'drag') {
    // The board says how it is drawn; a tile's middle on screen follows from the isometric projection.
    const iso = JSON.parse((await mat.getAttribute('data-iso'))!) as { width: number; height: number; ox: number; top: number; tw: number; th: number };
    const box = (await mat.locator('svg').boundingBox())!;
    const tile = (gx: number, gz: number) => ({
      x: box.x + ((iso.ox + ((gx - gz) * iso.tw) / 2) / iso.width) * box.width,
      y: box.y + ((iso.top + ((gx + gz) * iso.th) / 2) / iso.height) * box.height,
    });
    const from = tile(0.5, 0.5), to = tile(w - 0.5, d - 0.5);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();
  } else {
    await mat.focus();
    for (let guard = 0; guard < 30; guard++) {
      const [cw, cd] = await sizeOnMat(page);
      if (cw === w && cd === d) break;
      await mat.press(cw < w ? 'ArrowRight' : cw > w ? 'ArrowLeft' : cd < d ? 'ArrowDown' : 'ArrowUp');
    }
  }
  await expect(page.getByTestId('workshop-size')).toHaveText(`${w} × ${d} tiles`);
};

/** Describes the piece and orders it. Says whether the order went in as the daily free design. */
export const orderDesign = async (page: Page, prompt: string): Promise<{ daily: boolean }> => {
  await page.getByTestId('create-prompt').fill(prompt);
  const go = page.getByTestId('create-go');
  await expect(go).toBeEnabled();
  const daily = (await go.innerText()).includes('Daily free design');
  // Remember when it was ordered, so an older design with the same words (a shared player's) is not taken for it.
  await page.evaluate((prompt) => {
    const w = window as unknown as { __ordered?: Record<string, number> };
    w.__ordered = { ...w.__ordered, [prompt]: Date.now() };
  }, prompt);
  await go.click();
  return { daily };
};

/** Waits until the design described by `prompt` (or the one on the bench) is finished, and returns it. */
export const finishedDesign = async (page: Page, prompt?: string, timeout = 30_000): Promise<MadeDesign> => {
  let made: MadeDesign | undefined;
  await expect.poll(async () => {
    made = await page.evaluate((prompt) => {
      const s = (window as unknown as { __game: { getState(): GameState } }).__game.getState();
      const since = prompt ? ((window as unknown as { __ordered?: Record<string, number> }).__ordered?.[prompt] ?? 0) - 2000 : 0;
      const jobs = [s.studioJob, ...s.studioDone].filter(j => j?.status === 'ready' && (!prompt || j.prompt === prompt) && (j.createdAt ?? 0) >= since);
      return jobs[0]?.result?.asset;
    }, prompt);
    return !!made;
  }, { timeout }).toBe(true);
  return made!;
};

/**
 * Orders a design in the workshop (opening it from Build if it is not open yet) and waits until it is on the
 * turntable, finished. The workshop is left open with the piece ready to place.
 */
export const makeDesign = async (page: Page, prompt: string, size: [number, number] = [2, 2], timeout = 30_000): Promise<MadeDesign & { daily: boolean }> => {
  if (!(await page.getByTestId('workshop').isVisible())) await openWorkshop(page);
  await setWorkshopSize(page, ...size);
  const { daily } = await orderDesign(page, prompt);
  const design = await finishedDesign(page, prompt, timeout);
  await expect(page.getByTestId('workshop-name')).toHaveText(design.name);
  return { ...design, daily };
};

/**
 * Finds open ground for a w × d piece from the island data: grass with no structure near it
 * (or sea near the shore for things that float), clear of the given rectangles.
 */
export const findOpenSpot = (island: IslandLike, w: number, d: number, opts: { sea?: boolean; within?: Rect; avoid?: Rect[]; skip?: number } = {}): Spot => {
  const { grid } = island;
  const tile = (x: number, y: number) => grid.t[y * grid.w + x];
  const structures = island.objects.filter(o => !/tree|bush|rock/.test(o.assetId));
  const overlaps = (a: Rect, b: Rect) => a.x0 < b.x0 + b.w && b.x0 < a.x0 + a.w && a.y0 < b.y0 + b.d && b.y0 < a.y0 + a.d;
  const r = opts.within ?? { x0: 3, y0: 3, w: grid.w - 6, d: grid.h - 6 };
  let skip = opts.skip ?? 0;
  for (let ty = r.y0; ty + d <= r.y0 + r.d; ty++)
    for (let tx = r.x0; tx + w <= r.x0 + r.w; tx++) {
      const rect = { x0: tx, y0: ty, w, d };
      if (tx < 3 || ty < 3 || tx + w > grid.w - 3 || ty + d > grid.h - 3) continue;
      if (grid.fishingCourt && overlaps(rect, grid.fishingCourt)) continue;
      if (opts.avoid?.some(a => overlaps({ x0: a.x0 - 1, y0: a.y0 - 1, w: a.w + 2, d: a.d + 2 }, rect))) continue;
      let ok = true;
      for (let y = ty; y < ty + d && ok; y++)
        for (let x = tx; x < tx + w && ok; x++) {
          if (tile(x, y) !== (opts.sea ? '0' : '1')) ok = false;
          if (structures.some(o => Math.hypot(o.x - x - 0.5, o.z - y - 0.5) < 3)) ok = false;
        }
      // No tree or rock on it either, so that what is placed there is never refused for them.
      if (ok && island.objects.some(o => o.x > tx && o.x < tx + w && o.z > ty && o.z < ty + d)) ok = false;
      // Something that floats is moored near the shore, where the camera and the player can see it.
      if (ok && opts.sea) {
        let shore = false;
        for (let y = ty - 2; y < ty + d + 2 && !shore; y++) for (let x = tx - 2; x < tx + w + 2 && !shore; x++) shore = tile(x, y) === '1';
        ok = shore;
      }
      if (ok && skip-- <= 0) return { x: tx, y: ty };
    }
  throw new Error(`No open ${w} × ${d} ${opts.sea ? 'sea' : 'grass'} on this island`);
};

/** Brings a tile rectangle into view and taps a point of it that only the island is under. */
export const tapGround = async (page: Page, rect: Rect): Promise<void> => {
  await page.evaluate((rect) => (window as unknown as { __engine: WorkshopEngine }).__engine.focusLand([rect]), rect);
  // Wait until the camera has finished its glide: the spot stays put on screen.
  let last = { x: -1, y: -1 };
  await expect.poll(async () => {
    const p = await page.evaluate(({ x0, y0, w, d }) => (window as unknown as { __engine: WorkshopEngine }).__engine.screenAtTile(x0 + w / 2, y0 + d / 2), rect);
    const still = !!p && Math.hypot(p.x - last.x, p.y - last.y) < 0.5;
    if (p) last = p;
    return still;
  }, { intervals: [250] }).toBe(true);
  const point = await page.evaluate(({ x0, y0, w, d }) => {
    const engine = (window as unknown as { __engine: WorkshopEngine }).__engine;
    // Anywhere less than half a tile from the middle snaps the piece to exactly this rectangle.
    const steps = [0, 0.15, -0.15, 0.3, -0.3, 0.45, -0.45];
    const offsets = steps.flatMap(dx => steps.map(dz => [dx, dz])).sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]));
    for (const [dx, dz] of offsets) {
      const p = engine.screenAtTile(x0 + w / 2 + dx, y0 + d / 2 + dz);
      if (p && document.elementFromPoint(p.x, p.y) instanceof HTMLCanvasElement) return p;
    }
    return null;
  }, rect);
  if (!point) throw new Error(`Tiles ${rect.x0},${rect.y0} ${rect.w}×${rect.d} are covered on screen`);
  await page.mouse.click(point.x, point.y);
};

/**
 * Places one of the player's own designs with the normal place tool: picked from Build → Objects → Owned
 * (unless the workshop or its notice already handed it to the place tool), then tapped onto the map with
 * its corner at `spot`. The draft is not saved.
 */
export const placeOwnedDesign = async (page: Page, design: string, spot: Spot): Promise<{ id: string; x: number; z: number }> => {
  const asset = await page.evaluate((design) => {
    const s = (window as unknown as { __game: { getState(): GameState } }).__game.getState();
    const all = [...s.customAssets, ...[s.studioJob, ...s.studioDone].flatMap(j => j?.result ? [j.result.asset] : [])];
    return all.find(a => a.id === design) ?? all.find(a => a.name === design);
  }, design);
  if (!asset) throw new Error(`The player owns no design called ${design}`);
  const placing = await gameState(page, s => s.edit?.tool === 'place' ? s.edit.assetId : null);
  if (placing !== asset.id) {
    if (!(await page.getByTestId('editor').isVisible())) await page.getByTestId('tool-build').click();
    await page.getByTestId('tool-objects').click();
    await page.getByTestId('group-owned').click();
    await page.getByTestId('asset-' + asset.id).click();
    await expect(page.getByTestId('asset-' + asset.id)).toHaveAttribute('aria-pressed', 'true');
  }
  const turns = await gameState(page, s => s.edit?.turns ?? 0);
  const [w, d] = turns % 2 ? [asset.footprint[1], asset.footprint[0]] : asset.footprint;
  await tapGround(page, { x0: spot.x, y0: spot.y, w, d });
  const at = { x: spot.x + w / 2, z: spot.y + d / 2 };
  const placedAt = () => page.evaluate(({ id, at }) => {
    const s = (window as unknown as { __game: { getState(): GameState } }).__game.getState();
    return s.edit?.state.objects.find(o => o.assetId === id && o.x === at.x && o.z === at.z) ?? null;
  }, { id: asset.id, at });
  await expect.poll(placedAt, { message: `${asset.name} placed with its corner at ${spot.x},${spot.y}` }).not.toBeNull();
  const placed = (await placedAt())!;
  return { id: placed.id, x: placed.x, z: placed.z };
};

export const engineStats =(page: Page): Promise<Stats> =>
  page.evaluate(() => (window as unknown as { __engine: EngineHandle }).__engine.getStats());

export const waitFrames = async (page: Page, count: number): Promise<void> => {
  const start = await page.evaluate(() => (window as unknown as { __engine: EngineHandle }).__engine.frames);
  await page.waitForFunction(
    (target) => (window as unknown as { __engine: EngineHandle }).__engine.frames >= target,
    start + count,
    { timeout: 60_000 }
  );
};
