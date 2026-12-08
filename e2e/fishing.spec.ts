import { expect, test } from '@playwright/test';
import type { Line, Object3D, OrthographicCamera } from 'three';
import { openGame } from './helpers';
import { planCast, SPECIES } from '../src/shared/world/fishing';

type FishingWindow = {
  __engine: {
    rig: {
      camera: OrthographicCamera;
      controls: { getAzimuthalAngle(): number };
      isMoving(): boolean;
      captureView(): { target: { toArray(): number[] }; zoom: number };
    };
    renderer: { domElement: HTMLCanvasElement };
    groundHeight(x: number, z: number): number;
    pickAt(x: number, y: number): unknown;
    scene: { getObjectByName(name: string): Object3D | undefined };
  };
};

test('a player can board the fishing boat, miss, and try again using the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const errors = await openGame(page, 'user=fisher&post=quiet-shore&quality=medium');
  const dayCardClose = page.getByTestId('day-card-close');
  if (await dayCardClose.isVisible()) await dayCardClose.click();
  const dock = page.getByTestId('tool-fish');
  await dock.click();
  await expect(page.getByTestId('fish-start')).toBeFocused();
  await page.getByTestId('fish-start').press('Enter');
  const view = page.getByTestId('fishing');
  const action = page.getByTestId('fish-action');
  const water = page.getByTestId('fish-water');
  await expect(water).toBeFocused();
  await expect(action).toHaveCount(0);
  await water.press('Enter');
  await expect(view).toHaveAttribute('data-phase', 'ready');
  await page.waitForFunction(() => !(window as unknown as FishingWindow).__engine.rig.isMoving());
  await water.press('ArrowRight');
  await expect(page.getByTestId('fish-aim')).toBeVisible();
  await water.press('Enter');
  await expect(view).toHaveAttribute('data-phase', 'waiting');
  await action.press('Enter');
  await expect(view).toHaveAttribute('data-phase', 'missed');
  await action.press('Enter');
  await expect(view).toHaveAttribute('data-phase', 'ready');
  const ticket = page.waitForResponse((response) => response.url().endsWith('/api/fishing/cast') && response.ok());
  await water.press('ArrowLeft');
  await water.press('Enter');
  const { id } = await (await ticket).json();
  const plan = planCast(id);
  await page.waitForFunction(
    () => document.querySelector('[data-testid="fishing"]')?.getAttribute('data-phase') === 'bite',
    null,
    { timeout: 30000 }
  );
  await action.press('Enter');
  const fight = await page.evaluate(async () => {
    const { scene } = (window as unknown as FishingWindow).__engine;
    const line = scene.getObjectByName('angler-line') as Line;
    const ripples = scene.getObjectByName('breaking-ripples') as Line;
    const crowns = scene.getObjectByName('angler-splash-crowns') as Line;
    const hits = crowns.geometry.getAttribute('impact') as import('three').BufferAttribute;
    const crank = scene.getObjectByName('shore-angling')!.getObjectByName('reel-handle')!;
    const startRotation = crank.rotation.x;
    const startHits = hits.version;
    const startVersion = (ripples.geometry.getAttribute('impact') as import('three').BufferAttribute).version;
    const points = line.geometry.getAttribute('position'), end = points.count - 1;
    const positions: number[][] = [];
    const start = performance.now();
    do {
      await new Promise(requestAnimationFrame);
      positions.push([points.getX(end), points.getY(end), points.getZ(end)]);
    } while (performance.now() - start < 950);
    return { span: Math.max(...positions.map(([x,,z]) => Math.hypot(x - positions[0][0], z - positions[0][2]))),
      y: Math.max(...positions.map(([,y]) => y)),
      crankTravel: crank.rotation.x - startRotation,
      slaps: hits.version - startHits,
      impacts: (ripples.geometry.getAttribute('impact') as import('three').BufferAttribute).version - startVersion };
  });
  expect(fight.crankTravel).toBeGreaterThan(.5);
  expect(fight.span).toBeGreaterThan(.15);
  expect(fight.y).toBeGreaterThan(.20);
  expect(fight.y).toBeLessThan(.38);
  expect(fight.slaps).toBeGreaterThan(0);
  expect(fight.impacts).toBeGreaterThan(2);
  await expect(view).toHaveAttribute('data-phase', 'caught', {timeout: 15000});
  const note = view.getByTestId('catch-note');
  await expect(note.getByRole('heading')).toHaveText(SPECIES[plan.species]);
  await expect(note).toContainText(plan.cm + ' cm');
  await expect(note.locator('i[lang="la"]')).toHaveText(
    ['Salmo trutta', 'Scomber scombrus', 'Dicentrarchus labrax'][plan.species]
  );
  await expect(note.locator('p')).toHaveText(/.{40,}/);
  await expect(view).toContainText('Entered in this week');
  // Sample through a burst of kicks. The +Z snout stays on the line, above the tail.
  const hanging = await page.evaluate(async () => {
    const { scene } = (window as unknown as FishingWindow).__engine;
    const fish = scene.getObjectByName('angler-catch')!;
    const line = scene.getObjectByName('angler-line') as Line;
    const points = line.geometry.getAttribute('position');
    let minUp = 1,
      maxGap = 0,
      minDrop = Infinity, tailClearance = Infinity;
    const deck = scene.getObjectByName('angler-deck')!;
    const until = performance.now() + 1100;
    do {
      await new Promise(requestAnimationFrame);
      const mouth = fish.localToWorld(fish.position.clone().set(0, 0.013 * Math.sin(1.2 * Math.PI), 0.31));
      const end = line.localToWorld(fish.position.clone().fromBufferAttribute(points, points.count - 1));
      const tip = line.localToWorld(fish.position.clone().fromBufferAttribute(points, 0));
      minUp = Math.min(minUp, fish.getWorldDirection(fish.position.clone()).y);
      maxGap = Math.max(maxGap, mouth.distanceTo(end));
      minDrop = Math.min(minDrop, tip.y - end.y);
      const tail = fish.localToWorld(fish.position.clone().set(0, -.04, -.478));
      tailClearance = Math.min(tailClearance, deck.worldToLocal(tail).y);
    } while (performance.now() < until);
    return { minUp, maxGap, minDrop, tailClearance };
  });
  expect(hanging.minUp).toBeGreaterThan(0.9);
  expect(hanging.maxGap).toBeLessThan(0.001);
  expect(hanging.tailClearance).toBeGreaterThan(0);
  expect(hanging.minDrop).toBeGreaterThan(0.25);
  await action.press('Enter');
  await expect(view).toHaveAttribute('data-phase', 'ready');
  await expect(note).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(view).toHaveCount(0);
  await expect(dock).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>(window as unknown as FishingWindow).__engine.scene.getObjectByName('island-fishing-record')?.userData.record?.cm)).toBeGreaterThan(0);
  await dock.click();
  await expect(page.getByTestId('pier-champion')).toContainText('cm');
  await page.getByTestId('fish-book').click();
  const entry = page.getByTestId('fish-journal').getByText(SPECIES[plan.species],{exact:true}).locator('..');
  await expect(entry).toContainText('caught · Best');
  await page.getByTestId('fish-start').click();
  await expect.poll(()=>page.evaluate(()=>(window as unknown as FishingWindow).__engine.scene.getObjectByName('anglers-cup')?.visible)).toBe(true);
  await page.keyboard.press('Escape');
  expect(errors).toEqual([]);
});

test('an untouched bite slips away and leaving the pier restores the island camera', async ({ page }) => {
  const errors = await openGame(page, 'user=angler&post=salt-marsh&quality=medium');
  const close = page.getByTestId('day-card-close');
  if (await close.isVisible()) await close.click();
  await page.waitForFunction(
    () => (window as unknown as FishingWindow).__engine && !(window as unknown as FishingWindow).__engine.rig.isMoving()
  );
  const before = await page.evaluate(() => {
    const v = (window as unknown as FishingWindow).__engine.rig.captureView();
    return { target: v.target.toArray(), zoom: v.zoom };
  });
  await page.getByTestId('tool-fish').click();
  await page.getByTestId('fish-start').click();
  const view = page.getByTestId('fishing');
  await page.waitForFunction(() => !(window as unknown as FishingWindow).__engine.rig.isMoving());
  await page.getByTestId('fish-water').press('ArrowRight');
  await page.getByTestId('fish-water').press('Enter');
  await expect(view).toHaveAttribute('data-phase', 'missed', { timeout: 20000 });
  await expect(view).toContainText('slipped away');
  await page.getByTestId('fish-close').click();
  await page.waitForFunction(() => !(window as unknown as FishingWindow).__engine.rig.isMoving());
  const after = await page.evaluate(() => {
    const v = (window as unknown as FishingWindow).__engine.rig.captureView();
    return {
      target: v.target.toArray(),
      zoom: v.zoom,
      tackle: !!(window as unknown as FishingWindow).__engine.scene.getObjectByName('shore-angling'),
    };
  });
  expect(after.tackle).toBe(false);
  expect(after.zoom).toBeCloseTo(before.zoom, 3);
  after.target.forEach((n, i) => expect(n).toBeCloseTo(before.target[i], 3));
  expect(errors).toEqual([]);
});

test('orbit through 360 degrees and place the float on the exact water tapped among swimming fish', async ({ page }) => {
  await page.setViewportSize({ width: 1160, height: 760 });
  const errors = await openGame(page, 'post=freewater-shore&user=river&quality=medium');
  const close = page.getByTestId('day-card-close');
  if (await close.isVisible()) await close.click();
  let casts = 0;
  page.on('request', req => { if (req.url().endsWith('/api/fishing/cast')) casts++; });
  await page.getByTestId('tool-fish').click();
  const dialog = page.getByTestId('fishing');
  await expect(dialog).toHaveAttribute('data-phase', 'intro');
  await expect(page.getByTestId('fish-action')).toHaveCount(0);
  await page.getByTestId('fish-start').click();
  await expect(page.getByTestId('fishing')).toHaveAttribute('data-phase', 'ready');
  await page.waitForFunction(() => !(window as unknown as FishingWindow).__engine.rig.isMoving());

  const cabin = await page.evaluate(() => {
    const e = (window as unknown as FishingWindow).__engine;
    const launch = e.scene.getObjectByName('fishing-launch')!;
    const roof = launch.localToWorld(launch.position.clone().set(0, 1.23, -2.15)).project(e.rig.camera);
    const rect = e.renderer.domElement.getBoundingClientRect();
    const x = rect.x + (roof.x + 1) * rect.width / 2, y = rect.y + (1 - roof.y) * rect.height / 2;
    return {x, y, onSurface:document.elementFromPoint(x,y)?.classList.contains('fish-water-input')};
  });
  expect(cabin.onSurface).toBe(true);
  await page.mouse.click(cabin.x,cabin.y);
  await expect(dialog).toHaveAttribute('data-phase','ready');
  expect(casts).toBe(0);

  const positions = () => page.evaluate(() =>
    (window as unknown as FishingWindow).__engine.scene.getObjectByName('angling-school')!.children
      .filter(fish => fish.visible).map(fish => fish.position.toArray()));
  const before = await positions();
  expect(before.length).toBeGreaterThan(3);
  expect(before.every(([, y]) => y < -.12)).toBe(true);
  const angle = () => page.evaluate(() => (window as unknown as FishingWindow).__engine.rig.controls.getAzimuthalAngle());
  let last = await angle(), travel = 0;
  for (let i = 0; i < 6; i++) {
    await page.mouse.move(260, 300);
    await page.mouse.down({button: i % 2 ? 'right' : 'left'});
    await page.mouse.move(705, 300, {steps: 14});
    await page.mouse.up({button: i % 2 ? 'right' : 'left'});
    await page.waitForTimeout(270);
    const now = await angle();
    travel += Math.atan2(Math.sin(now - last), Math.cos(now - last));
    last = now;
  }
  expect(Math.abs(travel)).toBeGreaterThan(2 * Math.PI);
  expect(casts).toBe(0);
  await expect(dialog).toHaveAttribute('data-phase', 'ready');
  const after = await positions();
  expect(after.filter((p, i) => Math.hypot(p[0] - before[i][0], p[2] - before[i][2]) > .015).length).toBeGreaterThan(3);
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(1400);
  const point = await page.evaluate(() => {
    const e = (window as unknown as FishingWindow).__engine;
    const root = e.scene.getObjectByName('shore-angling')!;
    const box = e.renderer.domElement.getBoundingClientRect();
    for (let z = 4.8; z < 7; z += .4) for (let x = -3; x <= 3; x += .4) {
      const p = root.localToWorld(root.position.clone().set(x, 0, z));
      if (e.groundHeight(p.x, p.z) > 0) continue;
      p.project(e.rig.camera);
      const sx = box.x + (p.x + 1) * box.width / 2, sy = box.y + (1 - p.y) * box.height / 2;
      if (document.elementFromPoint(sx, sy)?.classList.contains('fish-water-input') && !e.pickAt(sx, sy))
        return { sx, sy, x, z };
    }
    throw Error('No visible open water for this cast');
  });
  await page.mouse.click(point.sx, point.sy);
  await expect(dialog).toHaveAttribute('data-phase', 'waiting');
  await expect.poll(() => page.evaluate(({x,z}) => {
    const bob = (window as unknown as FishingWindow).__engine.scene.getObjectByName('angler-float')!;
    return Math.hypot(bob.position.x - x, bob.position.z - z);
  }, point)).toBeLessThan(.03);
  expect(casts).toBe(1);
  // While the float is out, tapping a different patch casts to that patch.
  const next = await page.evaluate(({x,z}) => {
    const e = (window as unknown as FishingWindow).__engine;
    const root = e.scene.getObjectByName('shore-angling')!;
    const rect = e.renderer.domElement.getBoundingClientRect();
    for (const dx of [.85, -.85, 1.2, -1.2]) {
      const p = root.localToWorld(root.position.clone().set(x+dx, 0, z));
      if (e.groundHeight(p.x, p.z) > 0) continue;
      p.project(e.rig.camera);
      const sx = rect.x + (1+p.x)*rect.width/2, sy = rect.y + (1-p.y)*rect.height/2;
      if (document.elementFromPoint(sx,sy)?.classList.contains('fish-water-input') && !e.pickAt(sx,sy))
        return {sx,sy,x:x+dx,z};
    }
    throw Error('No second open patch');
  }, point);
  await page.mouse.click(next.sx, next.sy);
  await expect.poll(() => page.evaluate(({x,z}) => {
    const bob = (window as unknown as FishingWindow).__engine.scene.getObjectByName('angler-float')!;
    return Math.hypot(bob.position.x-x, bob.position.z-z);
  }, next)).toBeLessThan(.03);
  expect(casts).toBe(2);
  await page.keyboard.press('Escape');
  expect(errors).toEqual([]);
});

test('touch orbit and pinch do not cast; a tap in quiet water can attract a fish from below', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, viewport: { width: 412, height: 820 }, hasTouch: true, isMobile: true });
  try {
    const errors = await openGame(page, 'post=quiet-touch-test&user=sailor&quality=medium');
    const close = page.getByTestId('day-card-close');
    if (await close.isVisible()) await close.tap();
    await page.getByTestId('tool-fish').tap();
    await page.getByTestId('fish-start').tap();
    await expect(page.getByTestId('fishing')).toHaveAttribute('data-phase', 'ready');
    await page.waitForFunction(() => !(window as unknown as FishingWindow).__engine.rig.isMoving());
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: number[][]) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: points.map(([id, x, y]) => ({ id, x, y, radiusX: 4, radiusY: 4 })),
    });
    let casts = 0;
    page.on('request', r => { if (r.url().endsWith('/api/fishing/cast')) casts++; });
    const camera = () => page.evaluate(() => {
      const { rig } = (window as unknown as FishingWindow).__engine;
      return [rig.controls.getAzimuthalAngle(), rig.camera.zoom];
    });
    const [yaw, zoom] = await camera();
    await touch('touchStart', [[1, 100, 320]]);
    await touch('touchMove', [[1, 235, 320]]);
    await touch('touchEnd', []);
    await touch('touchStart', [[1, 50, 370], [2, 350, 370]]);
    for (let i = 1; i <= 4; i++) await touch('touchMove', [[1, 50 + 24 * i, 370], [2, 350 - 24 * i, 370]]);
    await touch('touchEnd', []);
    await page.waitForTimeout(1350);
    const [turned, smaller] = await camera();
    expect(Math.abs(turned - yaw)).toBeGreaterThan(.15);
    expect(smaller).toBeLessThan(zoom);
    expect(casts).toBe(0);
    // Zoom out once more to choose open sea beyond the cruising school. A fish
    // within seven tiles can legitimately swim up before the deep-water visitor.
    await touch('touchStart', [[1, 50, 370], [2, 350, 370]]);
    for (let i = 1; i <= 4; i++) await touch('touchMove', [[1, 50 + 24 * i, 370], [2, 350 - 24 * i, 370]]);
    await touch('touchEnd', []);
    await page.waitForTimeout(1350);
    const point = await page.evaluate(() => {
      const e = (window as unknown as FishingWindow).__engine;
      const school = e.scene.getObjectByName('angling-school')!;
      const bounds = e.renderer.domElement.getBoundingClientRect();
      let best: {sx:number; sy:number; gap:number} | undefined;
      const swimmers = school.children.filter(f => f.visible);
      for (let z = 30; z >= 7; z--) for (let x = -18; x <= 18; x++) {
        const p = school.position.clone().set(x, 0, z);
        const gap = Math.min(...swimmers.map(f => f.position.distanceTo(p)));
        if (gap < 9 || (best && gap <= best.gap)) continue;
        school.localToWorld(p);
        if (e.groundHeight(p.x, p.z) > 0) continue;
        p.project(e.rig.camera);
        const sx = bounds.x + (p.x + 1) * bounds.width / 2, sy = bounds.y + (1 - p.y) * bounds.height / 2;
        if (document.elementFromPoint(sx, sy)?.classList.contains('fish-water-input') && !e.pickAt(sx, sy))
          best = { sx, sy, gap };
      }
      if (!best) throw Error('No quiet water in view');
      return best;
    });
    await page.touchscreen.tap(point.sx, point.sy);
    const dialog = page.getByTestId('fishing');
    await expect(dialog).toHaveAttribute('data-phase', 'waiting');
    await page.waitForFunction(() => (window as unknown as FishingWindow).__engine.scene.getObjectByName('deepwater-fish')?.visible);
    const approach = await page.evaluate(async () => {
      const { scene } = (window as unknown as FishingWindow).__engine;
      const fish = scene.getObjectByName('deepwater-fish')!;
      const bob = scene.getObjectByName('angler-float')!;
      const previous = fish.position.clone(), move = previous.clone(), forward = previous.clone();
      let travel = 0, lowestAlignment = 1, maxStep = 0;
      const start = performance.now();
      while (document.querySelector('[data-testid="fishing"]')?.getAttribute('data-phase') === 'waiting' && performance.now()-start < 20000) {
        await new Promise(requestAnimationFrame);
        move.subVectors(fish.position, previous).setY(0);
        previous.copy(fish.position);
        const step = move.length();
        if (step > .001) {
          travel += step;
          maxStep = Math.max(maxStep, step);
          forward.set(Math.sin(fish.rotation.y), 0, Math.cos(fish.rotation.y));
          lowestAlignment = Math.min(lowestAlignment, move.normalize().dot(forward));
        }
      }
      forward.set(Math.sin(fish.rotation.y), 0, Math.cos(fish.rotation.y));
      const snout = previous.addScaledVector(forward, .31 * fish.scale.x);
      return { travel, lowestAlignment, maxStep, mouthGap: Math.hypot(snout.x-bob.position.x,snout.z-bob.position.z) };
    });
    expect(approach.travel).toBeGreaterThan(.4);
    expect(approach.lowestAlignment).toBeGreaterThan(.94);
    expect(approach.maxStep).toBeLessThan(.17);
    expect(approach.mouthGap).toBeLessThan(.06);
    await page.getByTestId('fish-action').tap();
    await expect(dialog).toHaveAttribute('data-phase', 'caught', {timeout: 15000});
    expect(casts).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

test('a full journal equips the pearl float on the physical rig', async ({page}) => {
  await page.route('**/api/fishing', route=>route.fulfill({json:{record:null,champion:null,
    journal:Object.fromEntries(SPECIES.map(name=>[name,{count:1,best:35}]))}}));
  await openGame(page,'user=pearl&post=pearl-shore&quality=medium');
  await page.getByTestId('tool-fish').click();
  await page.getByTestId('fish-book').click();
  await expect(page.getByTestId('fish-journal')).toContainText('Pearl float equipped');
  await page.getByTestId('fish-start').click();
  await expect.poll(()=>page.evaluate(()=>(window as unknown as FishingWindow).__engine.scene.getObjectByName('pearl-float-collar')?.visible)).toBe(true);
});

test('stone skipping scores the first splash and saves a three-stone game across visits', async ({ page }) => {
  await page.setViewportSize({width:390,height:780});
  const errors = await openGame(page,'user=pebble&post=skipping-cove&quality=medium');
  const medallion = page.getByTestId('harbor-skip-open');
  await expect(medallion.locator('.event__fresh')).toHaveCount(1);
  await medallion.click();
  const game = page.getByTestId('stone-game'), action = page.getByTestId('skip-throw');
  const firstTarget = async()=>page.evaluate(()=>{
    const e=(window as unknown as FishingWindow).__engine, r=e.scene.getObjectByName('skip-target')!;
    const p=r.getWorldPosition(r.position.clone()).project(e.rig.camera);
    const rect=e.renderer.domElement.getBoundingClientRect();
    return {x:rect.x+(p.x+1)*rect.width/2,y:rect.y+(1-p.y)*rect.height/2};
  });
  await page.waitForFunction(()=>!(window as unknown as FishingWindow).__engine.rig.isMoving());
  const target=await firstTarget();
  await page.mouse.click(target.x,target.y);
  await action.focus();
  await page.keyboard.down('Space');
  await expect(game).toHaveAttribute('data-phase','charge');
  await page.waitForFunction(()=>{const m=document.querySelector('meter');return !!m && m.value>=.20 && m.value<=.28;});
  await page.keyboard.up('Space');
  await expect(game).toContainText('In the ring!');
  await game.getByRole('button',{name:'Next stone'}).click();
  await expect(action).toBeFocused();
  await action.press('ArrowRight');
  await action.press('Enter');
  await expect(game).toContainText('Wide of the ring.');
  await game.getByRole('button',{name:'Next stone'}).click();
  await action.press('Enter');
  await expect(game).toContainText('Best on this device');
  const total=parseInt(await game.locator('strong').innerText(),10);
  expect(total).toBeGreaterThan(12);
  await game.getByRole('button',{name:'Play again'}).click();
  await expect(game).toHaveAttribute('data-round','1');
  await page.getByRole('button',{name:'Leave stone skipping'}).click();
  await expect(game).toHaveCount(0);
  // Back on the island the medallion carries the saved best and today's seal is gone.
  await expect(medallion.locator('.event__tag')).toHaveText('Best ' + total);
  await expect(medallion.locator('.event__fresh')).toHaveCount(0);
  await medallion.click();
  await expect(game).toBeVisible();
  expect(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.includes('lands-skipping')).map(k=>Number(localStorage.getItem(k))))).toContain(total);
  expect(errors).toEqual([]);
});
