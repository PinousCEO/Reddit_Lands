import { expect, test } from '@playwright/test';
import type { InitResponse, StudioJobDTO } from '../src/shared/api/contracts';
import { registerAssets } from '../src/shared/assets/catalog';
import { canUseLot, placeObject, type Rect } from '../src/shared/world/editor';
import { canClaim } from '../src/shared/world/land';
import { decodeGrid, getTile, Terrain } from '../src/shared/world/terrain';
import { openGame, waitFrames } from './helpers';

test('a cruise terminal and its ship can be made and saved in adjoining water lots', async ({ page }) => {
  const stamp = Date.now().toString(36);
  const post = 'marine-' + stamp, user = 'sailor_' + stamp;
  const headers = { 'x-dev-post': post, 'x-dev-user': user };
  const market = await (await page.request.get('/api/market', { headers })).json();
  expect(market.generator?.isMock).toBe(true);
  const make = async (id: string, prompt: string) => {
    const requestId = stamp + '-' + id;
    const r = await page.request.post('/api/assets/jobs', { headers, data: { requestId, prompt, footprint: [4, 2] } });
    expect(r.status()).toBe(202);
    const read = async (): Promise<StudioJobDTO> =>
      (await (await page.request.get('/api/assets/jobs/' + requestId, { headers })).json()).job;
    await expect.poll(async () => (await read()).status).toBe('ready');
    return (await read()).result!.asset;
  };
  const pier = await make('pier', '유람선 탑승장');
  const ship = await make('liner', '탑승장 옆에 산호색 굴뚝 두 개가 달린 유람선');
  expect([pier.marine?.kind, ship.marine?.kind]).toEqual(['pier', 'liner']);
  registerAssets([pier, ship]);
  const { island } = (await (await page.request.get('/api/init', { headers })).json()) as InitResponse;
  const grid = decodeGrid(island.grid), state = { grid, objects: island.objects };
  let best: { rect: Rect; score: number; objects: typeof island.objects } | undefined;
  for (let y = 3; y < grid.height - 4; y++) for (let x = 2; x < grid.width - 5; x++) {
    const rect = { x0: x, y0: y, w: 4, d: 4 };
    if (!canClaim(grid.width, island.objects, island.claims ?? [], rect, 't2_' + user).ok) continue;
    const dock = { ...rect, d: 2 }, berth = { ...dock, y0: y + 2 };
    if (!canUseLot(state, dock) || !canUseLot(state, berth)) continue;
    const first = placeObject(state, { id: 'boarding', assetId: pier.id, ...dock, quarterTurns: 0 });
    const both = first && placeObject(first, { id: 'liner', assetId: ship.id, ...berth, quarterTurns: 0 });
    if (!both) continue;
    let score = -Math.abs(x - grid.width / 2) * .05;
    for (let dx = 0; dx < 4; dx++) {
      if (getTile(grid, x + dx, y - 1) !== Terrain.Sea) score += 4;
      if (getTile(grid, x + dx, y) === Terrain.Sea) score++;
      if (getTile(grid, x + dx, y + 2) === Terrain.Sea) score += 2;
    }
    if (!best || score > best.score) best = { rect, score, objects: both.objects };
  }
  if (!best) throw Error('No two adjacent coastal lots available');
  const buy = await page.request.post('/api/land/buy', { headers, data: { revision: island.revision, ...best.rect } });
  expect(buy.ok()).toBe(true);
  const saved = await page.request.post('/api/island/save', { headers, data: {
    revision: (await buy.json()).island.revision, grid: island.grid, objects: best.objects,
  } });
  expect(saved.ok()).toBe(true);
  await page.setViewportSize({ width: 1080, height: 680 });
  const errors = await openGame(page, `land=1&quality=high&adaptive=0&post=${post}&user=${user}`);
  await page.getByTestId('clock').click();
  await page.getByTestId('tool-cinematic').click();
  await expect(page.getByTestId('cinematic-exit')).toBeVisible();
  await page.evaluate(() => (window as unknown as { __engine: { focusObject(id: string): void } }).__engine.focusObject('boarding'));
  await waitFrames(page, 85);
  await page.screenshot({ path: 'e2e/shots/cruise-terminal-and-ship.png' });
  expect(errors).toEqual([]);
});
