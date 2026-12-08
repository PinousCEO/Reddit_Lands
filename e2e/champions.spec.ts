import { expect, test, type Page } from '@playwright/test';
import type { EconomyResponse } from '../src/shared/api/contracts';
import { planCast } from '../src/shared/world/fishing';
import { openGame, waitFrames } from './helpers';
import { buildOwnedBuilding, clickBuilding } from './ownedBuilding';

type Scene = { getObjectByName(name: string): { getWorldPosition(v: unknown): { y: number; project(c: unknown): { x: number; y: number } }; position: { constructor: new () => unknown }; children: unknown[] } | undefined };
type EngineHandle = { scene: Scene; rig: { camera: unknown; captureView(): { target: { copy(v: unknown): void }; zoom: number }; restoreView(v: unknown): void; isMoving(): boolean }; renderer: { domElement: HTMLCanvasElement } };

/** Frames the island trophy and taps it like a player. */
const tapTrophy = async (page: Page) => {
  await page.evaluate(() => {
    const e = (window as unknown as { __engine: EngineHandle }).__engine;
    const cup = e.scene.getObjectByName('anglers-cup')!;
    const at = cup.getWorldPosition(new cup.position.constructor());
    const view = e.rig.captureView();
    view.target.copy(at);
    view.zoom = 3.2;
    e.rig.restoreView(view);
  });
  await page.waitForFunction(() => !(window as unknown as { __engine: EngineHandle }).__engine.rig.isMoving());
  await waitFrames(page, 10);
  const spot = await page.evaluate(() => {
    const e = (window as unknown as { __engine: EngineHandle }).__engine;
    const cup = e.scene.getObjectByName('anglers-cup')!;
    const at = cup.getWorldPosition(new cup.position.constructor());
    at.y += 0.6;
    const p = at.project(e.rig.camera);
    const r = e.renderer.domElement.getBoundingClientRect();
    return { x: r.left + (p.x + 1) * r.width / 2, y: r.top + (1 - p.y) * r.height / 2 };
  });
  await page.mouse.click(spot.x, spot.y);
};

test('the island fishing champion: their shops glow when the trophy is tapped, and draw more residents', async ({ page }) => {
  test.setTimeout(150_000);
  const stamp = Date.now().toString(36);
  const post = 'crown-' + stamp, angler = 'angler' + stamp;
  const headers = { 'x-dev-post': post, 'x-dev-user': angler, 'x-dev-open-land': '1' };
  // The angler runs two places on this island: the village café and bakery, taken over.
  const cafe = await buildOwnedBuilding(page, headers, 'builtin:cafe');
  const bakery = await buildOwnedBuilding(page, headers, 'builtin:bakery');
  // And lands the island's first fish, by the same rules as the game (bite within the window after casting).
  const { id } = await (await page.request.post('/api/fishing/cast', { headers, data: {} })).json();
  const plan = planCast(id);
  await page.waitForTimeout((plan.bite + 0.6) * 1000);
  const landed = await page.request.post('/api/fishing/land', { headers, data: { id, hook: plan.bite + 0.25, noticedAt: 0 } });
  expect(landed.ok(), await landed.text()).toBe(true);
  expect((await landed.json()).award.champion).toBe(true);

  const { economy }: EconomyResponse = await (await page.request.get('/api/economy', { headers })).json();
  expect(economy.champions).toEqual([expect.objectContaining({ game: 'fishing', userId: 't2_' + angler, name: angler })]);
  expect(economy.places.filter(p => p.crown).map(p => p.objectId).sort()).toEqual([bakery.id, cafe.id].sort());

  // Someone else visits the island and taps the trophy.
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors = await openGame(page, `adaptive=0&quality=medium&post=${post}&user=visitor${stamp}`);
  await waitFrames(page, 20);
  await expect(page.locator('.place-tag[data-crown]')).toHaveCount(2);
  await tapTrophy(page);
  const card = page.getByTestId('island-spotlight');
  await expect(card).toBeVisible();
  await expect(page.getByTestId('spotlight-name')).toHaveText('u/' + angler);
  await expect(card).toHaveAttribute('data-glowing', '2');
  await expect(page.getByTestId('spotlight-note')).toContainText('(2)');
  // Both buildings glow, and a line of light runs from the trophy to each of them.
  await expect.poll(() => page.evaluate(() => {
    const glow = (window as unknown as { __engine: EngineHandle }).__engine.scene.getObjectByName('champion-glow') as unknown as { children: { name: string }[] } | undefined;
    return glow ? glow.children.filter(c => c.name === 'glow-link').length : 0;
  })).toBe(2);
  await expect(page.getByTestId('island-spotlight')).toContainText('the fish in the island trophy');
  // Only the champion's name tags stay up.
  await expect(page.locator('.place-tag:not([data-crown])').first()).toBeHidden();
  await waitFrames(page, 40);
  await page.screenshot({ path: 'e2e/shots/champion-spotlight.png' });
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { __engine: EngineHandle }).__engine.scene.getObjectByName('champion-glow'))).toBe(false);
  expect(errors).toEqual([]);
});

test('the ledger’s top earner and an owner’s name each light up that player’s places', async ({ page }) => {
  test.setTimeout(150_000);
  const stamp = Date.now().toString(36);
  const post = 'spot-' + stamp, owner = 'grocer' + stamp;
  const headers = { 'x-dev-post': post, 'x-dev-user': owner, 'x-dev-open-land': '1' };
  const cafe = await buildOwnedBuilding(page, headers, 'builtin:cafe');
  await buildOwnedBuilding(page, headers, 'builtin:bakery');
  // A couple of island hours so the cafe and bakery earn and their owner is ranked.
  expect((await page.request.get('/dev/advance?hours=2')).ok()).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors = await openGame(page, `adaptive=0&quality=medium&post=${post}&user=neighbor${stamp}`);
  await waitFrames(page, 20);
  const glowing = () => page.evaluate(() => (window as unknown as { __engine: EngineHandle }).__engine.scene.getObjectByName('champion-glow')?.children.length ?? 0);
  const spotlight = page.getByTestId('island-spotlight');

  // Ledger: tap the first row of today's ranking.
  await page.getByTestId('tool-ledger').click();
  await expect(page.getByTestId('rank-1')).toContainText('u/' + owner);
  await page.getByTestId('rank-show-1').click();
  await expect(page.getByTestId('ledger')).toHaveCount(0);
  await expect(spotlight).toHaveAttribute('data-kind', 'rank');
  await expect(page.getByTestId('spotlight-name')).toHaveText('u/' + owner);
  await expect(spotlight).toHaveAttribute('data-glowing', '2');
  await expect.poll(glowing).toBe(10);
  await waitFrames(page, 40);
  await page.screenshot({ path: 'e2e/shots/spotlight-rank.png' });
  await page.getByTestId('spotlight-close').click();
  await expect(spotlight).toHaveCount(0);
  await expect.poll(glowing).toBe(0);

  // A building card: tap its owner's name.
  await clickBuilding(page, cafe.id);
  await page.getByTestId('owner-spotlight').click();
  await expect(spotlight).toHaveAttribute('data-kind', 'owner');
  await expect(page.getByTestId('spotlight-name')).toHaveText('u/' + owner);
  await expect(spotlight).toHaveAttribute('data-glowing', '2');
  await expect(page.getByTestId('spotlight-note')).toContainText('2 open for business');
  await expect.poll(glowing).toBe(10);
  await waitFrames(page, 40);
  await page.screenshot({ path: 'e2e/shots/spotlight-owner.png' });
  await page.keyboard.press('Escape');
  await expect(spotlight).toHaveCount(0);
  expect(errors).toEqual([]);
});
