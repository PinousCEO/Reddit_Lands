import { expect, test, type Page } from '@playwright/test';
import type { CreateAssetResponse, InitResponse } from '../src/shared/api/contracts';
import { getBuiltinAsset } from '../src/shared/assets/catalog';
import { canPlace, type Rect } from '../src/shared/world/editor';
import { canClaim } from '../src/shared/world/land';
import { decodeGrid } from '../src/shared/world/terrain';
import { openGame, openSplash, waitFrames } from './helpers';

type GameWindow = Window & { __game: { getState(): {
  chooseAsset(id: string): void;
  placeAt(x: number, z: number): boolean;
  selected: { id: string } | null;
} } };

test('neighbors save concurrent drafts and a feed visitor lands at the building in the story', async ({ page, browser }) => {
  const post = `life-${Date.now()}`;
  const headers = (user: string) => ({ 'x-dev-post': post, 'x-dev-user': user });
  const init = async (user: string): Promise<InitResponse> =>
    (await page.request.get('/api/init', { headers: headers(user) })).json();
  const id = Date.now().toString(36);
  const builder = 'architect_' + id, neighbor = 'gardener_' + id;
  const schoolResponse = await page.request.post('/api/assets/create', { headers: headers(builder),
    data: { daily: true, footprint: [2, 2], prompt: 'A middle school' } });
  expect(schoolResponse.ok()).toBeTruthy();
  const { asset: school, charged }: CreateAssetResponse = await schoolResponse.json();
  expect(charged).toBe(0);

  const buy = async (user: string, asset: typeof school): Promise<Rect> => {
    const { island } = await init(user);
    const state = { grid: decodeGrid(island.grid), objects: island.objects };
    const [w, d] = asset.footprint;
    for (let y0 = 3; y0 < island.grid.h - d; y0++) {
      for (let x0 = 3; x0 < island.grid.w - w; x0++) {
        const rect = { x0, y0, w, d };
        if (!canPlace(state, asset, rect).ok || !canClaim(island.grid.w, island.objects, island.claims ?? [], rect, 't2_' + user).ok) continue;
        const res = await page.request.post('/api/land/buy', { headers: headers(user), data: { ...rect, revision: island.revision } });
        expect(res.ok()).toBeTruthy();
        return rect;
      }
    }
    throw new Error('No buildable plot');
  };
  const bench = getBuiltinAsset('builtin:bench')!;
  const schoolLot = await buy(builder, school);
  const benchLot = await buy(neighbor, bench);
  const other = await browser.newPage();
  const query = (user: string) => `land=1&quality=medium&adaptive=0&post=${post}&user=${user}`;
  const stage = async (p: Page, assetId: string, rect: Rect) => {
    await p.getByTestId('tool-build').click();
    expect(await p.evaluate(({ assetId, rect }) => {
      const state = (window as unknown as GameWindow).__game.getState();
      state.chooseAsset(assetId);
      return state.placeAt(rect.x0 + rect.w / 2, rect.y0 + rect.d / 2);
    }, { assetId, rect })).toBe(true);
  };
  try {
    await openGame(page, query(builder));
    await openGame(other, query(neighbor));
    await stage(page, school.id, schoolLot);
    await stage(other, bench.id, benchLot);
    await page.bringToFront();
    await page.getByTestId('edit-save').click();
    await expect(page.getByTestId('guide-community')).toContainText('residents');
    await expect(page.getByTestId('guide-biz')).toHaveCount(0);
    await expect(page.getByTestId('guide-community')).toBeInViewport();
    await waitFrames(page, 60);
    await page.screenshot({ path: 'e2e/shots/island-life-school.png' });
    await other.bringToFront();
    await other.getByTestId('edit-save').click();
    await expect(other.getByTestId('guide-reach')).toContainText('tiles');
    const final = await init(neighbor);
    expect(final.wallet!.balance).toBe(5000 - bench.cost);
    expect((await init(builder)).wallet!.balance).toBe(5000);
    const seen = final.island.objects.find(o => o.owner === 't2_' + neighbor && o.assetId === bench.id);
    expect(seen).toBeTruthy();
    expect(final.island.objects.some(o => o.assetId === school.id)).toBeTruthy();

    await page.bringToFront();
    await page.setViewportSize({ width: 390, height: 780 });
    await openSplash(page, query(builder));
    await expect(page.locator('.tag__meta')).toContainText(bench.name);
    await page.screenshot({ path: 'e2e/shots/island-life-feed.png' });
    await page.getByRole('button', { name: 'Visit this place' }).click();
    // The camera goes there. Nothing is selected for the visitor: a tap does that.
    await expect(page.getByTestId('tool-overview')).toBeVisible({ timeout: 15_000 });
    await waitFrames(page, 30);
    expect(await page.evaluate(() => (window as unknown as GameWindow).__game.getState().selected)).toBeNull();
    await expect(page.getByTestId('building-summary')).toHaveCount(0);

    // Its owner follows the same headline and gets the view of it, without its edit controls opening unasked.
    await openSplash(page, query(neighbor));
    await page.getByRole('button', { name: 'Visit this place' }).click();
    await expect(page.getByTestId('tool-build')).toBeVisible({ timeout: 15_000 });
    await waitFrames(page, 30);
    expect(await page.evaluate(() => (window as unknown as GameWindow).__game.getState().selected)).toBeNull();
    await expect(page.getByTestId('object-actions')).toHaveCount(0);
  } finally {
    await other.close();
  }
});
