import { expect, type Page } from '@playwright/test';
import type { InitResponse, SaveIslandResponse } from '../src/shared/api/contracts';
import type { PlacedObject } from '../src/shared/world/islandGenerator';
import { getBuiltinAsset } from '../src/shared/assets/catalog';

/** Rebuild a fixture on the same site through the standalone open-land editor, preserving its camera and pedestrian routes. */
export const buildOwnedBuilding = async (page: Page, headers: Record<string, string>, assetId: string): Promise<PlacedObject> => {
  const initial = await page.request.get('/api/init', { headers });
  expect(initial.ok()).toBe(true);
  const { island, viewer }: InitResponse = await initial.json();
  const site = island.objects.find(o => o.assetId === assetId && !o.owner);
  if (!site) throw new Error(`Missing unowned fixture site for ${assetId}`);
  const id = `rebuilt-${site.id}`;
  // A rebuild costs the building's full price; the fixture owner is refunded it so their wallet starts as a new player's.
  const refund = await page.request.get('/dev/coins?amount=' + (getBuiltinAsset(assetId)?.cost ?? 0), { headers });
  expect(refund.ok()).toBe(true);
  const objects = island.objects.map(o => o.id === site.id ? { ...o, id } : o);
  const saved = await page.request.post('/api/island/save', { headers, data: { revision: island.revision, grid: island.grid, objects } });
  expect(saved.ok(), await saved.text()).toBe(true);
  const result: SaveIslandResponse = await saved.json();
  const building = result.island.objects.find(o => o.id === id);
  if (!viewer.userId || !building || building.owner !== viewer.userId) throw new Error('The fixture builder does not own their new building');
  return building;
};
type Handle = {
  screenBoundsOf(id: string): DOMRect | null;
  pickAt(x: number, y: number): { id: string } | null;
};

export const clickBuilding = async (page: Page, id: string): Promise<void> => {
  const pos = await page.evaluate(id => {
    const engine = (window as unknown as { __engine: Handle }).__engine;
    const box = engine.screenBoundsOf(id);
    if (!box) return null;
    // Facades can be partly behind trees or the overlay. Click visible, selectable geometry.
    for (const dy of [.5, .35, .65, .2, .8]) for (const dx of [.5, .35, .65, .2, .8]) {
      const x = box.left + box.width * dx, y = box.top + box.height * dy;
      if (document.elementFromPoint(x, y) instanceof HTMLCanvasElement && engine.pickAt(x, y)?.id === id) return { x, y };
    }
    return null;
  }, id);
  if (!pos) throw new Error(`No exposed part of building ${id} could be clicked`);
  await page.mouse.click(pos.x, pos.y);
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { __game: { getState(): { selected: { id: string } | null } } }).__game.getState().selected?.id)).toBe(id);
};


