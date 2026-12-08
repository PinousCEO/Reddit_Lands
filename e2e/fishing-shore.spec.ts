import { expect, test } from '@playwright/test';
import { openGame } from './helpers';
import { planCast, SPECIES } from '../src/shared/world/fishing';
import type { Object3D } from 'three';

test('the boat stays offshore as the keeper gives up the deck to real anglers', async ({
  page,
  browser,
}) => {
  const post = 'shared-pier-' + Date.now();
  const angler = await browser.newPage();
  try {
    const open = async (p: typeof page, user: string) => {
      await openGame(p, 'post=' + post + '&user=' + user + '&quality=medium');
      const close = p.getByTestId('day-card-close');
      if (await close.isVisible()) await close.click();
    };
    await open(page, 'Spectator');
    await open(angler, 'Willow');
    const seen = (name: string) =>
      page.evaluate((n) => {
        const root = (window as unknown as { __engine: { scene: Object3D } }).__engine.scene.getObjectByName(n);
        return !!root && root.visible;
      }, name);
    await expect.poll(() => seen('village-angler')).toBe(true);
    await expect.poll(() => seen('island-fishing-record')).toBe(true);
    const grid = (await (await page.request.get('/api/init', {headers:{'x-dev-post':post}})).json()).island.grid;
    const bounds = await page.evaluate(() => {
      const scene = (window as unknown as {__engine:{scene:Object3D}}).__engine.scene;
      const launch = scene.getObjectByName('fishing-launch') as import('three').Mesh;
      const vertices = launch.geometry.getAttribute('position');
      const point = launch.position.clone();
      let nearest = Infinity;
      for (let i=0; i<vertices.count; i++) {
        point.fromBufferAttribute(vertices as import('three').BufferAttribute,i);
        nearest = Math.min(nearest,launch.localToWorld(point).z);
      }
      return { nearest, hulls:scene.getObjectByName('angling-fleet')!.children.length };
    });
    expect(bounds.hulls).toBe(1);
    expect(bounds.nearest).toBeGreaterThan(grid.h/2);
    expect(grid.fishingCourt.y0).toBeGreaterThanOrEqual(grid.h);
    await angler.getByTestId('tool-fish').click();
    await angler.getByTestId('fish-start').click();
    await expect.poll(() => seen('visiting-angler'), { timeout: 15000 }).toBe(true);
    expect(await seen('village-angler')).toBe(false);
    const costumes = (p: typeof page) => p.evaluate(() => {
      let count = 0;
      (window as unknown as { __engine: { scene: Object3D } }).__engine.scene.traverse(node => {
        if (node.name === 'chibi-angler') count += (node as import('three').InstancedMesh).count;
      });
      return count;
    });
    await expect.poll(() => costumes(page)).toBe(1);
    await expect.poll(() => costumes(angler)).toBe(1);
    const site = await page.evaluate(() => {
      const s = (window as unknown as { __engine: { scene: Object3D } }).__engine.scene;
      const guest = s.getObjectByName('visiting-angler')!;
      return {
        name: guest.userData.name,
        x: guest.position.x,
        z: guest.position.z,
        rect: s.getObjectByName('island-fishing-record')!.userData.footprint,
      };
    });
    const origin = await angler.evaluate(() => {
      const r = (window as unknown as { __engine: { scene: Object3D } }).__engine.scene.getObjectByName(
        'shore-angling'
      )!;
      return { x: r.position.x, z: r.position.z };
    });
    expect(site.name.toLowerCase()).toBe('willow');
    expect(site.x).toBeCloseTo(origin.x);
    expect(site.z).toBeCloseTo(origin.z);
    expect(site.rect).toMatchObject({ w: 5, d: 5 });
    // Sight lines to every text row must reach the lettering before any part of the plinth.
    const sight = await page.evaluate(() => {
      const e = (window as unknown as { __engine: { scene: Object3D; raycaster: import('three').Raycaster } }).__engine;
      const marker = e.scene.getObjectByName('island-fishing-record')!;
      const ray = new (e.raycaster.constructor as typeof import('three').Raycaster)();
      return ['front','right','back','left'].map(side => 'record-tablet-'+side).every((name) => {
        const face = marker.getObjectByName(name)!;
        const direction = face.getWorldDirection(face.position.clone()).setY(0.62).normalize();
        for (const x of [-1.18, 0, 1.18])
          for (const y of [-0.32, 0, 0.34]) {
            const target = face.localToWorld(face.position.clone().set(x, y, 0));
            ray.set(target.clone().addScaledVector(direction, 10), direction.clone().negate());
            if (ray.intersectObject(marker, true)[0]?.object !== face) return false;
          }
        return true;
      });
    });
    expect(sight).toBe(true);
    await page.getByTestId('tool-fish').click();
    await page.getByTestId('fish-start').click();
    await expect.poll(() => costumes(angler), { timeout: 15000 }).toBe(2);
    await expect.poll(() => costumes(page)).toBe(2);
    const deckPosition = (p: typeof page, name:string) => p.evaluate(n => {
      const scene = (window as unknown as {__engine:{scene:Object3D}}).__engine.scene;
      const actor = scene.getObjectByName(n)!;
      return [actor.position.x,actor.position.z];
    },name);
    const second = await deckPosition(page,'shore-angling');
    expect(second).toEqual(await deckPosition(angler,'visiting-angler'));
    expect(Math.hypot(second[0]-origin.x,second[1]-origin.z)).toBeGreaterThan(.4);
    await page.getByTestId('fish-close').click();
    await angler.getByTestId('fish-close').click();
    await expect.poll(() => seen('visiting-angler'), { timeout: 15000 }).toBe(false);
    await expect.poll(() => seen('village-angler')).toBe(true);
    await expect.poll(() => costumes(page)).toBe(1);
  } finally {
    await angler.close();
  }
});

test('long angler names have a separate row from the catch and fit on a narrow phone', async ({ page }) => {
  const record = { name: 'WWWWWWWWWWWWWWWWWWWW', species: 'Atlantic mackerel', cm: 43 };
  await page.setViewportSize({ width: 320, height: 568 });
  await page.route('**/api/fishing', (r) => r.fulfill({ json: { record, champion: record, journal: {} } }));
  await page.route('**/api/fishing/company', (r) => r.fulfill({ json: { neighbor: record.name } }));
  await openGame(page, 'post=small-pier&user=Reader&quality=medium');
  await page.getByTestId('tool-fish').click();
  const row = page.getByTestId('pier-champion');
  await expect(row).toContainText(record.name);
  const name = (await row.locator('.pier-holder').boundingBox())!,
    title = (await row.locator('small').boundingBox())!,
    cm = (await row.locator('strong').boundingBox())!;
  expect(name.y).toBeGreaterThanOrEqual(Math.max(title.y + title.height, cm.y + cm.height) - 0.5);
  expect(title.x + title.width).toBeLessThanOrEqual(cm.x);
  expect(name.x + name.width).toBeLessThanOrEqual(320);
  await page.getByTestId('fish-start').click();
  await expect(page.locator('.pier-companion')).toContainText(record.name);
  const island = (await page.locator('.pier-place-name').boundingBox())!,
    companion = (await page.locator('.pier-companion').boundingBox())!,
    close = (await page.getByTestId('fish-close').boundingBox())!;
  expect(island.y + island.height).toBeLessThanOrEqual(companion.y + 0.5);
  expect(companion.x + companion.width).toBeLessThanOrEqual(close.x);
  const week = page.locator('.pier-week');
  await expect(week).toContainText(record.name);
  const details = (await week.locator('span').boundingBox())!,
    owner = (await week.locator('b').boundingBox())!;
  expect(details.y + details.height).toBeLessThanOrEqual(owner.y + 0.5);
});

test('a visitor sees the winning catch swim in the trophy and the record survives reopening the island', async ({page}) => {
  // Observe text painted on the in-world plaques themselves.
  type PaintedCanvas = HTMLCanvasElement & { rows?: Map<number,string> };
  await page.addInitScript(() => {
    const original = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function(...args) {
      const canvas = this.canvas as PaintedCanvas;
      (canvas.rows ??= new Map()).set(args[2],args[0]);
      original.apply(this,args);
    };
  });
  const post = 'angling-trophy-' + Date.now();
  const errors = await openGame(page,'post='+post+'&user=Observer&quality=medium');
  const inscriptions = () => page.evaluate(() => {
    const scene = (window as unknown as {__engine:{scene:Object3D}}).__engine?.scene;
    return ['front','right','back','left'].map(side => {
      const face = scene?.getObjectByName('record-tablet-'+side) as import('three').Mesh<
        import('three').BufferGeometry,import('three').MeshBasicMaterial> | undefined;
      const canvas = face?.material.map?.image as PaintedCanvas | undefined;
      return Array.from(canvas?.rows?.values() ?? []);
    });
  });
  await expect.poll(inscriptions).toEqual(Array(4).fill(expect.arrayContaining(['First catch awaits'])));
  const specimen = () => page.evaluate(() => {
    const scene = (window as unknown as {__engine:{scene:Object3D}}).__engine?.scene;
    const fish = scene?.getObjectByName('record-specimen');
    if (!fish?.visible) return null;
    const bodies = fish.children.filter(part => part.visible && (part as import('three').Mesh<
      import('three').BufferGeometry,import('three').MeshStandardMaterial>).material.map);
    return { bodies:bodies.map(body => body.name), scale:fish.scale.x, x:fish.position.x, y:fish.position.y };
  });
  expect(await specimen()).toBeNull();
  const cast = async (user:string) => {
    const headers = {'x-dev-post':post,'x-dev-user':user};
    const result = await page.request.post('/api/fishing/cast',{headers,data:{}});
    expect(result.ok()).toBe(true);
    const {id} = await result.json();
    return {id,headers,plan:planCast(id)};
  };
  const first = await cast('Rowan');
  let second = await cast('Juniper');
  // Exercise both a new species and a new length when the title changes hands.
  while (second.plan.cm === first.plan.cm || second.plan.species === first.plan.species) second = await cast('Juniper');
  const catches = [first, second].sort((a,b) => a.plan.cm-b.plan.cm);
  await page.waitForTimeout(1000 * (Math.max(...catches.map(c => c.plan.bite)) + .3));
  let rows: string[] = [];
  for (const {id,headers,plan} of catches) {
    const result = await page.request.post('/api/fishing/land',{headers,data:{id,hook:plan.bite+.1}});
    expect(result.ok()).toBe(true);
    const {champion,award} = await result.json();
    expect(award.champion).toBe(true);
    expect(champion.name.toLowerCase()).toBe(headers['x-dev-user'].toLowerCase());
    rows = ['ISLAND FISHING RECORD','u/'+champion.name,SPECIES[plan.species]+'   ·   '+plan.cm+' cm'];
    await expect.poll(inscriptions,{timeout:15000}).toEqual(Array(4).fill(rows));
    const displayed = await specimen();
    expect(displayed?.bodies).toEqual([champion.species]);
    expect(displayed?.scale).toBeCloseTo(champion.cm*.027/.788);
    expect(displayed?.y).toBeGreaterThan(2.8);
    expect(displayed?.y).toBeLessThan(4.46);
    await expect.poll(async () => Math.abs((await specimen())!.x-displayed!.x)).toBeGreaterThan(.04);
  }
  await page.reload();
  await expect.poll(inscriptions,{timeout:20000}).toEqual(Array(4).fill(rows));
  const winner = catches[1].plan;
  expect((await specimen())?.bodies).toEqual([SPECIES[winner.species]]);
  expect((await specimen())?.scale).toBeCloseTo(winner.cm*.027/.788);
  expect(errors).toEqual([]);
});
