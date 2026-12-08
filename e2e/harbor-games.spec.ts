import { test, expect, type Page } from '@playwright/test';
import type { Object3D, OrthographicCamera, Vector3 } from 'three';
import { openGame } from './helpers';
import { buildOwnedBuilding, clickBuilding } from './ownedBuilding';
import { golfLevel } from '../src/shared/world/harborGolf';

type TestView = { target: Vector3; offset: Vector3; zoom: number };
type Engine = {
  scene: Object3D;
  renderer: { domElement: HTMLCanvasElement };
  rig: { camera: OrthographicCamera; captureView(): TestView; restoreView(view: TestView): void; isMoving(): boolean };
};

async function enter(page: Page, kind: 'golf' | 'photo') {
  await page.getByTestId('harbor-' + kind + '-open').click();
}
test('a personal prize, a different layout on the same green, and progress across islands', async ({ page }) => {
  const post = 'golf-' + Date.now(), user = 'Moss'+Date.now();
  const headers = { 'x-dev-post':post, 'x-dev-user':user };
  const balance = async () => (await (await page.request.get('/api/init',{headers})).json()).wallet.balance;
  const errors = await openGame(page, 'post='+post+'&user='+user+'&quality=medium');
  const before = await balance();
  await enter(page,'golf');
  const game = page.getByTestId('harbor-golf');
  await expect(game).toHaveAttribute('data-level','1');
  const hole = golfLevel(1);
  await page.waitForFunction(()=>!(window as unknown as {__engine:Engine}).__engine.rig.isMoving());
  const cup = await page.evaluate(at=>{
    const e = (window as unknown as {__engine:Engine}).__engine;
    const deck = e.scene.getObjectByName('harbor-mini-golf')!;
    const point = deck.localToWorld(deck.position.clone().set(at.x,.61,at.z)).project(e.rig.camera);
    const r = e.renderer.domElement.getBoundingClientRect();
    return { x:r.left+(point.x+1)*r.width/2, y:r.top+(1-point.y)*r.height/2 };
  },hole.cup);
  await page.mouse.click(cup.x,cup.y);
  const d = Math.hypot(hole.cup.x-hole.tee.x,hole.cup.z-hole.tee.z);
  await page.getByRole('slider',{name:'Putt power'}).fill(String(Math.round((Math.sqrt(7.6*d)/8.8+.005)*100)));
  await page.getByRole('button',{name:'Putt',exact:true}).click();
  // The celebration takes the centre of the screen: title, points, prize, and only then the next level.
  const win = page.getByTestId('golf-win');
  await expect(win.getByRole('heading',{name:'Hole in one!'})).toBeVisible();
  await expect(game).toHaveAttribute('data-phase','cleared');
  await expect(win).toContainText('+100');
  await expect(game.getByRole('status')).toContainText('+75 Coins');
  await expect(game.getByRole('heading',{name:'Coral Stripe'})).toBeVisible();
  expect(await balance()).toBe(before+75);
  const next = page.getByRole('button',{name:'Next level'});
  await expect(next).toBeVisible();
  const box = (await next.boundingBox())!, size = page.viewportSize()!;
  expect(Math.abs(box.x + box.width / 2 - size.width / 2)).toBeLessThan(4);
  await next.click();
  await expect(game).toHaveAttribute('data-level','2');
  await expect(game).toContainText('Tide Bridge');
  expect(await page.evaluate(()=>{
    const e=(window as unknown as {__engine:Engine}).__engine;
    const green=e.scene.getObjectByName('harbor-green')!;
    return [green.userData.level, e.scene.getObjectsByProperty('name','harbor-green').length,
      e.scene.getObjectByName('harbor-golf-ball')!.children[0].visible];
  })).toEqual([2,1,true]);
  const viewport = page.viewportSize()!;
  // The whole course fits in the open screen below the top bar; nothing sits at the bottom.
  async function checkFraming() {
    await expect.poll(() => page.evaluate(() => {
      const cam = (window as unknown as {__engine: Engine}).__engine.rig.camera;
      const covered = document.querySelector('.golf-top')!.getBoundingClientRect().bottom / innerHeight;
      const free = 1 - Math.min(0.45, Math.max(0, covered));
      const target = Math.min((cam.right - cam.left) / 6.9, ((cam.top - cam.bottom) * free) / 11.9);
      return Math.abs(cam.zoom - target);
    })).toBeLessThan(.02);
    await page.waitForFunction(() => !(window as unknown as {__engine: Engine}).__engine.rig.isMoving());
    const fit = await page.evaluate(() => {
      const e = (window as unknown as {__engine: Engine}).__engine;
      const deck = e.scene.getObjectByName('harbor-mini-golf')!;
      const r = e.renderer.domElement.getBoundingClientRect();
      const ys = [[-2.5, -4.6], [2.5, -4.6], [-2.5, 4.6], [2.5, 4.6]].map(([x, z]) =>
        r.top + (1 - deck.localToWorld(deck.position.clone().set(x, .61, z)).project(e.rig.camera).y) * r.height / 2);
      return { top: Math.min(...ys), bottom: Math.max(...ys), bar: document.querySelector('.golf-top')!.getBoundingClientRect().bottom, height: innerHeight };
    });
    expect(fit.top).toBeGreaterThan(fit.bar);
    expect(fit.bottom).toBeLessThan(fit.height);
    await expect(page.locator('.golf-tray')).toHaveCount(0);
  }
  await page.setViewportSize({width: 390, height: 780});
  await page.waitForFunction(() => {
    const cam = (window as unknown as {__engine: Engine}).__engine.rig.camera;
    return (cam.right - cam.left) / (cam.top - cam.bottom) < 1;
  });
  await checkFraming();
  await page.setViewportSize(viewport);
  await page.waitForFunction(() => {
    const cam = (window as unknown as {__engine: Engine}).__engine.rig.camera;
    return (cam.right - cam.left) / (cam.top - cam.bottom) > 1;
  });
  await checkFraming();
  await openGame(page, 'post='+post+'-neighbor&user='+user+'&quality=medium');
  await enter(page,'golf');
  await expect(game).toHaveAttribute('data-level','2');
  expect(await (await page.request.get('/api/golf',{headers:{...headers,'x-dev-user':'Olive'}})).json()).toEqual({level:1,points:0});
  expect(errors).toEqual([]);
});

test('a putt finishes even when the browser stamps the first frame before the putt began', async ({ page }) => {
  const errors = await openGame(page, 'post=golf-frames-' + Date.now() + '&quality=medium');
  await enter(page, 'golf');
  const game = page.getByTestId('harbor-golf');
  await expect(game).toHaveAttribute('data-phase', 'aim');
  // Input-aligned browsers hand animation callbacks the frame's start time, which can precede the click handler.
  await page.evaluate(() => {
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => raf((time) => cb(time - 40));
  });
  await page.getByRole('slider', { name: 'Putt power' }).fill('30');
  await page.getByRole('button', { name: 'Putt', exact: true }).click();
  await expect(game).toHaveAttribute('data-phase', 'roll');
  await expect(game).not.toHaveAttribute('data-phase', 'roll', { timeout: 6000 });
  expect(['aim', 'saving', 'cleared']).toContain(await game.getAttribute('data-phase'));
  expect(errors).toEqual([]);
});

test('photograph a live island, reopen the album and hang the same print for a visiting neighbor', async ({
  page,
}) => {
  // A fresh owner each run: rebuilding the café costs its full price, and a long-lived dev server keeps wallets.
  const post = 'postcard-' + Date.now(),
    owner = 'Wren' + Date.now().toString(36),
    headers = { 'x-dev-post': post, 'x-dev-user': owner, 'x-dev-open-land': '1' };
  const shop = await buildOwnedBuilding(page, headers, 'builtin:cafe');
  const errors = await openGame(page, 'post=' + post + '&user=' + owner + '&quality=medium');
  await enter(page, 'photo');
  await page.getByTestId('photo-shutter').click();
  const print = page.getByTestId('postcard-print').locator('img');
  await expect(print).toBeVisible();
  const image = await print.getAttribute('src');
  expect(await print.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(576);
  await page.getByRole('button', { name: 'Keep postcard' }).click();
  await expect(page.getByRole('status')).toHaveText('Kept in your album.');
  await page.reload();
  await page.getByTestId('island-entry').waitFor({ state: 'hidden' });
  await enter(page, 'photo');
  await page.getByRole('button', { name: 'Album · 1/6' }).click();
  await page.getByRole('button', { name: /View postcard from/ }).click();
  await expect(print).toHaveAttribute('src', image!);
  await page.getByLabel('Your shop').selectOption(shop.id);
  await page.getByRole('button', { name: 'Hang at shop' }).click();
  await expect(page.getByRole('status')).toHaveText('Hanging at your shop.');
  await openGame(page, 'post=' + post + '&user=Olive&quality=medium');
  await clickBuilding(page, shop.id);
  await expect(page.getByTestId('postcard-print').locator('img')).toHaveAttribute('src', image!);
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          Boolean(
            (window as unknown as { __engine: { scene: Object3D } }).__engine.scene.getObjectByName(
              'postcard-frame-' + id
            )
          ),
        shop.id
      )
    )
    .toBe(true);
  expect(errors).toEqual([]);
});

test.describe('activity landmarks on the island', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 780 } });
  test('tap the public postcard rack and the western greens, and return directly to town', async ({ page }) => {
    const errors = await openGame(page, 'post=world-activity-entries&quality=medium');
    for (const [name, y] of [['island-postcard-stand', 1.2], ['golf-flag', .02]] as const) {
      const close = page.getByRole('button', { name: name === 'golf-flag' ? 'Leave golf' : 'Leave postcards' });
      // A resident who happens to walk across the landmark takes the tap (a person under the finger wins);
      // then let them go and tap the landmark again, as a player would.
      for (let attempt = 0; attempt < 3; attempt++) {
        const at = await page.evaluate(({ name, y }) => {
          const e = (window as unknown as { __engine: Engine }).__engine;
          const model = e.scene.getObjectByName(name)!;
          const target = model.localToWorld(model.position.clone().set(0, y, 0));
          const view = e.rig.captureView();
          view.target.copy(target);
          view.offset.set(.25, .95, 1).normalize().multiplyScalar(120);
          view.zoom = (e.rig.camera.right - e.rig.camera.left) / (name === 'golf-flag' ? 9 : 5);
          e.rig.restoreView(view);
          return { x: target.x, y: target.y, z: target.z };
        }, { name, y });
        await page.waitForFunction(() => !(window as unknown as {__engine: Engine}).__engine.rig.isMoving());
        const pixel = await page.evaluate(at => {
          const e = (window as unknown as { __engine: Engine }).__engine;
          const point = e.rig.camera.position.clone().set(at.x, at.y, at.z).project(e.rig.camera);
          const r = e.renderer.domElement.getBoundingClientRect();
          return { x: r.left + (point.x + 1) * r.width / 2, y: r.top + (1 - point.y) * r.height / 2 };
        }, at);
        await page.touchscreen.tap(pixel.x, pixel.y);
        if (await close.waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false)) break;
        const profile = page.getByTestId('resident-close');
        if (await profile.isVisible()) await profile.tap();
      }
      await expect(close).toBeVisible();
      await close.tap();
      await expect(page.getByTestId('tool-fish')).toBeVisible();
      await expect(page.getByTestId('fish-start')).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  });
});

