import { expect, test, type Page } from '@playwright/test';
import type { OrthographicCamera, Scene, Vector3, WebGLRenderer } from 'three';
import { openGame, waitFrames } from './helpers';
import { buildOwnedBuilding } from './ownedBuilding';
import type { CreateAssetResponse, EconomyResponse, InitResponse } from '../src/shared/api/contracts';

/**
 * How residents behave on screen: they never stand inside buildings or water,
 * they line up at a shop, and they gather around a landmark.
 */

test('a resident walks to a player-designed chair on the saved island and sits facing its rotation', async ({ page }) => {
  const post = 'chair-' + Date.now();
  const user = 'chairmaker';
  const headers = { 'x-dev-post': post, 'x-dev-user': user, 'x-dev-open-land':'1' };
  const init: InitResponse = await (await page.request.get('/api/init',{headers})).json();
  const made = await page.request.post('/api/assets/create',{headers,data:{ prompt:'A wooden chair', category:'decor', footprint:[1,1], daily:true }});
  expect(made.ok(),await made.text()).toBe(true);
  const { asset }: CreateAssetResponse = await made.json();
  expect(asset.amenity).toBe('seating');
  const original = init.island.objects.find(o=>o.assetId==='builtin:bench')!;
  const chair = { ...original, id:'promenade-chair', assetId:asset.id, rot:Math.PI/2 };
  const objects = init.island.objects.filter(o=> !['builtin:bench','builtin:table_set'].includes(o.assetId));
  const saved = await page.request.post('/api/island/save',{headers,data:{revision:init.island.revision,grid:init.island.grid,objects:[...objects,chair]}});
  expect(saved.ok(),await saved.text()).toBe(true);
  await page.request.get('/dev/advance?hours=0.02');
  const { economy }: EconomyResponse = await (await page.request.get('/api/economy',{headers})).json();
  expect(economy.rests?.some(r=>r.seatId===chair.id)).toBe(true);
  const errors = await openGame(page, 'quality=medium&post='+post+'&user='+user);
  await expect.poll(()=>page.evaluate(id=>{
    const engine = (window as unknown as { __engine:Handle }).__engine;
    return engine.residentsSnapshot().find(p=>p.goal===id && p.mode==='sit')?.yaw;
  },chair.id),{timeout:65000}).toBeCloseTo(Math.PI/2);
  expect(errors).toEqual([]);
});

test('a liked shop gets one walking heart for its operator on a new trip', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 740 });
  const post = 'heart-' + Date.now();
  const user = 'heartkeeper';
  const headers = { 'x-dev-post': post, 'x-dev-user': user, 'x-dev-open-land': '1' };
  const cafe = await buildOwnedBuilding(page, headers, 'builtin:cafe');
  const result = await page.request.post('/api/business/validate', { headers, data: { objectId: cafe.id, description: 'coffee and cake' } });
  expect(result.ok()).toBe(true);
  const neighbor = await context.newPage();
  for (const [tab, viewer] of [[page, user], [neighbor, 'heartneighbor']] as const) {
    await openGame(tab, `post=${post}&user=${viewer}&quality=medium`);
    await expect(tab.getByTestId('shop-heart')).toHaveCount(0);
  }
  // Hold each client's poll until both can watch exactly the same recorded outing.
  type Report = EconomyResponse['economy']['recent'];
  let released: Report = [];
  await context.route('**/api/economy', async route => {
    const response = await route.fetch();
    const body = await response.json() as EconomyResponse;
    body.economy.recent = released;
    await route.fulfill({ json: body });
  });
  await page.request.get('/dev/advance?hours=8');
  const report: EconomyResponse = await (await page.request.get('/api/economy', { headers })).json();
  const people = await snap(page);
  const journeys = report.economy.recent.filter(v => v.likesShop && v.objectId === cafe.id && !v.stayedHome && people[v.resident]);
  const trip = journeys.sort((a,b) => {
    const distance = (id: number) => Math.hypot(people[id].x-cafe.x, people[id].z-cafe.z);
    return distance(a.resident) - distance(b.resident);
  }).find(v => Math.hypot(people[v.resident].x-cafe.x, people[v.resident].z-cafe.z) > 3);
  if (!trip) throw new Error('No returning customer on the test street');
  type VisitWindow = Window & {
    __game: { getState(): Pick<InitResponse, 'island' | 'economy'> & { pollEconomy(): Promise<void> } };
    __engine: { onResidentSelect?: (who: { id: number; seed: number; role: 'resident' }) => void };
  };
  const poll = (tab: Page) => tab.evaluate(() => (window as unknown as VisitWindow).__game.getState().pollEconomy());
  // Freeze only the heart's CSS timeline to examine it while the world keeps moving.
  await page.addStyleTag({ content: '.shop-heart svg { animation-play-state: paused; animation-delay: -400ms; }' });
  released = [trip];
  await Promise.all([poll(page), poll(neighbor)]);
  const heart = page.getByTestId('shop-heart');
  await expect(heart).toHaveAttribute('data-resident', String(trip.resident));
  await expect(heart.locator('svg')).toBeVisible();
  await expect(heart.locator('svg')).toHaveCSS('width', '28px');
  await expect(heart.locator('svg')).toBeInViewport();
  await page.screenshot({ path: 'e2e/shots/shop-heart-overview-phone.png' });
  await expect(neighbor.getByTestId('shop-heart')).toHaveCount(0);
  expect(await neighbor.evaluate(() => (window as unknown as VisitWindow).__game.getState().economy.recent.at(-1)?.seq)).toBe(trip.seq);
  await page.evaluate(id => {
    const { __engine, __game } = window as unknown as VisitWindow;
    __engine.onResidentSelect?.({ id, seed: __game.getState().island.seed, role: 'resident' });
  }, trip.resident);
  await expect(page.getByTestId('resident-profile')).toBeVisible();
  await expect(heart.locator('svg')).toHaveCSS('width', '36px');
  await page.waitForTimeout(850);
  await expect(heart.locator('svg')).toBeInViewport();
  await page.screenshot({ path: 'e2e/shots/shop-heart-phone.png' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(heart.locator('svg')).toHaveCSS('animation-name', 'shop-heart-fade');
  await page.addStyleTag({ content: '.shop-heart svg { animation-play-state: running; }' });
  await expect(heart).toHaveCount(0);
  await poll(page);
  await expect(heart).toHaveCount(0);
});

type Snap = { x: number; z: number; yaw: number; mode: string; goal: string | null }[];
type Handle = {
  sendVisitor: (resident: number, objectId: string, buying?: boolean) => number | null;
  residentsSnapshot: () => Snap;
  focusObject: (id: string) => void;
};
type Obj = { id: string; assetId: string; x: number; z: number; rot: number };
type CameraView = { target: Vector3; offset: Vector3; zoom: number };
type RenderWindow = Window & { __engine: {
  scene: Scene;
  renderer: WebGLRenderer;
  rig: {
    camera: OrthographicCamera; controls: { target: Vector3 }; isMoving: () => boolean;
    captureView: () => CameraView; restoreView: (view: CameraView) => void;
    track: (subject: Vector3, zoom: number) => void; update: (dt: number, subject?: Vector3) => void;
  };
  focusResident: (id: number) => boolean;
  residentAt: (id: number) => { x: number; z: number } | null;
  screenAtTile: (x: number, z: number, height: number) => { x: number; y: number } | null;
} };

const snap = (page: Page): Promise<Snap> => page.evaluate(() => (window as unknown as { __engine: Handle }).__engine.residentsSnapshot());

test('the high-quality renderer paints colored resident bodies with their shadows switched off', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  const errors = await openGame(page, 'adaptive=0&quality=high&post=resident-paint');
  await page.waitForFunction(() => Boolean((window as unknown as RenderWindow).__engine?.scene.getObjectByName('chibi-plain')));
  expect(await page.evaluate(() => (window as unknown as RenderWindow).__engine.focusResident(0))).toBe(true);
  await page.waitForFunction(() => !(window as unknown as RenderWindow).__engine.rig.isMoving());
  const painted = await page.evaluate(() => {
    const e = (window as unknown as RenderWindow).__engine;
    const renderer = e.renderer;
    const people = e.scene.getObjectByName('residents')!;
    const person = e.residentAt(0)!;
    const anchor = e.screenAtTile(person.x, person.z, .28)!;
    const canvas = renderer.domElement;
    const buffer = document.createElement('canvas');
    buffer.width = canvas.clientWidth;
    buffer.height = canvas.clientHeight;
    const ctx = buffer.getContext('2d', { willReadFrequently: true })!;
    const read = () => {
      renderer.render(e.scene, e.rig.camera);
      ctx.drawImage(canvas, 0, 0, buffer.width, buffer.height);
      return ctx.getImageData(Math.round(anchor.x) - 85, Math.round(anchor.y) - 95, 170, 190).data;
    };
    const shadows = renderer.shadowMap.enabled;
    try {
      renderer.shadowMap.enabled = false;
      const withPeople = read();
      people.visible = false;
      const scenery = read();
      let count = 0;
      for (let i = 0; i < withPeople.length; i += 4) {
        const r = withPeople[i], g = withPeople[i + 1], b = withPeople[i + 2];
        const difference = Math.max(Math.abs(r - scenery[i]), Math.abs(g - scenery[i + 1]), Math.abs(b - scenery[i + 2]));
        if (difference > 16 && Math.max(r, g, b) - Math.min(r, g, b) > 20) count++;
      }
      return count;
    } finally {
      people.visible = true;
      renderer.shadowMap.enabled = shadows;
    }
  });
  expect(painted).toBeGreaterThan(450);
  const beforeClick = await page.evaluate(() => {
    const e = (window as unknown as RenderWindow).__engine;
    e.rig.camera.zoom *= .7;
    e.rig.camera.updateProjectionMatrix();
    const who = e.residentAt(0)!;
    return { chest: e.screenAtTile(who.x, who.z, .32)!, zoom: e.rig.camera.zoom };
  });
  await page.mouse.click(beforeClick.chest.x, beforeClick.chest.y);
  const profile = page.getByTestId('resident-profile');
  await expect(profile).toHaveAttribute('data-resident', '0');
  await expect(profile.getByRole('heading')).toHaveText(/\S+ \S+/);
  await expect(profile.locator('p')).not.toBeEmpty();
  await expect(profile.getByRole('separator')).toBeVisible();
  await expect(profile.locator('img')).toHaveCount(0);
  expect((await profile.boundingBox())!.y).toBeGreaterThan(350);
  await page.getByTestId('resident-close').click();
  await expect(profile).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as unknown as RenderWindow).__engine.rig.camera.zoom))
    .toBeCloseTo(beforeClick.zoom, 5);
  expect(errors).toEqual([]);
});

test('camera closes the screen-space gap to a moving resident as it zooms, then restores the browsing view', async ({ page }) => {
  await openGame(page, 'adaptive=0&quality=medium&post=resident-camera');
  const result = await page.evaluate(() => {
    const { rig } = (window as unknown as RenderWindow).__engine;
    const start = rig.captureView();
    const subject = start.target.clone();
    subject.x += 5;
    subject.z -= 2;
    rig.track(subject, start.zoom * 6);
    const distance = () => subject.distanceTo(rig.controls.target) * rig.camera.zoom;
    const initialGap = distance();
    const gaps: number[] = [];
    const zooms: number[] = [];
    for (let i = 0; i < 32; i++) {
      subject.z += .025;
      rig.update(1 / 60, subject);
      gaps.push(distance());
      zooms.push(rig.camera.zoom);
    }
    rig.restoreView(start);
    for (let i = 0; i < 30; i++) rig.update(1 / 60);
    const end = rig.captureView();
    return { initialGap, gaps, zooms, startZoom: start.zoom, endZoom: end.zoom,
      panError: end.target.distanceTo(start.target), angleError: end.offset.distanceTo(start.offset) };
  });
  expect(result.zooms[0]).toBeGreaterThan(result.startZoom);
  expect(result.gaps[0]).toBeLessThan(result.initialGap);
  for (let i = 1; i < result.gaps.length; i++) expect(result.gaps[i]).toBeLessThanOrEqual(result.gaps[i - 1] + 1e-6);
  expect(result.gaps.at(-1)).toBeCloseTo(0, 6);
  expect(result.panError).toBeLessThan(1e-6);
  expect(result.angleError).toBeLessThan(1e-6);
  expect(result.endZoom).toBeCloseTo(result.startZoom, 6);
});

test('residents walk around buildings, queue at shops and gather at landmarks', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const post = `res-${Date.now()}`;
  const user = `r${Date.now() % 100000000}`;
  const headers = { 'x-dev-post': post, 'x-dev-user': user, 'x-dev-open-land': '1' };
  const cafe = await buildOwnedBuilding(page, headers, 'builtin:cafe');
  const errors = await openGame(page, `adaptive=0&quality=medium&post=${post}&user=${user}`);
  await waitFrames(page, 30);
  const init = await (await page.request.get('/api/init', { headers: { 'x-dev-post': post } })).json();
  const island = init.island as { grid: { w: number; t: string }; objects: Obj[] };
  const tower = island.objects.find((o) => o.assetId === 'builtin:lighthouse');
  if (!tower) throw new Error('Missing village lighthouse');

  // Tiles covered by buildings (footprints, taking quarter turns into account).
  const FOOT: Record<string, [number, number]> = { 'builtin:cafe': [3, 2], 'builtin:bakery': [3, 2], 'builtin:cottage': [2, 2], 'builtin:townhouse': [2, 2], 'builtin:lighthouse': [2, 2], 'builtin:fountain': [2, 2] };
  const solid = new Set<string>();
  for (const o of island.objects) {
    const f = FOOT[o.assetId];
    if (!f) continue;
    const odd = Math.round(o.rot / (Math.PI / 2)) % 2 !== 0;
    const w = odd ? f[1] : f[0];
    const d = odd ? f[0] : f[1];
    for (let y = Math.round(o.z - d / 2); y < Math.round(o.z + d / 2); y++) for (let x = Math.round(o.x - w / 2); x < Math.round(o.x + w / 2); x++) solid.add(`${x},${y}`);
  }

  // Watch them for a while: nobody is ever inside a building or standing in the sea.
  let moved = 0;
  let previous = await snap(page);
  expect(previous.length).toBeGreaterThanOrEqual(6);
  for (let round = 0; round < 12; round++) {
    await page.waitForTimeout(450);
    const now = await snap(page);
    now.forEach((r, i) => {
      const tx = Math.floor(r.x);
      const ty = Math.floor(r.z);
      expect(solid.has(`${tx},${ty}`), `resident ${i} inside a building at ${tx},${ty}`).toBe(false);
      expect(island.grid.t[ty * island.grid.w + tx], `resident ${i} in the sea at ${tx},${ty}`).not.toBe('0');
      if (previous[i] && Math.hypot(r.x - previous[i].x, r.z - previous[i].z) > 0.05) moved++;
    });
    previous = now;
  }
  expect(moved).toBeGreaterThan(10); // they are actually walking

  const opened = await page.request.post('/api/business/validate', {
    headers: { 'x-dev-post': post, 'x-dev-user': user, 'Content-Type': 'application/json' },
    data: { objectId: cafe.id, description: 'coffee and cake' },
  });
  expect(opened.status()).toBe(200);
  await page.getByTestId('tool-ledger').click(); // refreshes the books -> the cafe is now a shop for the residents
  await expect(page.getByTestId(`ledger-row-${cafe.id}`)).toContainText('new');
  await page.getByTestId('ledger-close').click();

  // Five neighbors go shopping together. Dispersed residents can all arrive after the
  // previous customer has already been served, which exercises throughput but never forms a line.
  const dispatched = await page.evaluate(
    (shop) => {
      const e = (window as unknown as { __engine: Handle }).__engine;
      const residents = e.residentsSnapshot().map((r, i) => ({ ...r, i }));
      const assigned = new Set<number>();
      const send = (target: Obj, count: number, buying = false) => {
        const nearby = [...residents].sort((a, b) => Math.hypot(a.x - target.x, a.z - target.z) - Math.hypot(b.x - target.x, b.z - target.z));
        let sent = 0;
        for (const resident of nearby) {
          if (assigned.has(resident.i)) continue;
          const actor = e.sendVisitor(resident.i, target.id, buying);
          if (actor === null || assigned.has(actor)) continue;
          assigned.add(actor);
          if (++sent === count) break;
        }
        return sent;
      };
      const buyers = send(shop, 5, true);
      const browsers = send(shop, 3);
      e.focusObject(shop.id);
      return { buyers, browsers };
    }, cafe
  );
  expect(dispatched).toEqual({ buyers: 5, browsers: 3 });

  // A line forms at the cafe (people in 'queue' mode, standing close together in a row)...
  await expect
    .poll(async () => (await snap(page)).filter((r) => r.mode === 'queue' && r.goal === cafe.id).length, { timeout: 45_000, intervals: [500] })
    .toBeGreaterThanOrEqual(2);
  const line = (await snap(page)).filter((r) => r.mode === 'queue' && r.goal === cafe.id);
  for (const r of line) expect(Math.hypot(r.x - cafe.x, r.z - cafe.z)).toBeLessThan(5.5);
  // The line is made of buyers only: however many drift towards the cafe, it never holds more than the five who are buying.
  let longest = 0;
  for (let i = 0; i < 24; i++) {
    longest = Math.max(longest, (await snap(page)).filter((r) => r.mode === 'queue' && r.goal === cafe.id).length);
    await page.waitForTimeout(250);
  }
  expect(longest).toBeLessThanOrEqual(5);
  await waitFrames(page, 20);
  await page.screenshot({ path: 'e2e/shots/31-queue.png' });

  // Send visitors to the lighthouse once the shop observation is finished so their
  // stay there (a few seconds) doesn't end while we are still watching the queue.
  const sightseeing = await page.evaluate(target => {
    const e = (window as unknown as { __engine: Handle }).__engine;
    const people = e.residentsSnapshot().map((p, i) => ({ p, i }))
      .sort((a, b) => Math.hypot(a.p.x - target.x, a.p.z - target.z) - Math.hypot(b.p.x - target.x, b.p.z - target.z));
    const accepted = new Set<number>();
    for (const { i } of people) {
      if (accepted.has(i)) continue;
      const actor = e.sendVisitor(i, target.id);
      if (actor !== null) accepted.add(actor);
      if (accepted.size >= 5) break;
    }
    return accepted.size;
  }, tower);
  expect(sightseeing).toBe(5);
  await expect
    .poll(async () => (await snap(page)).filter((r) => r.mode === 'watch' && r.goal === tower.id).length, { timeout: 45_000, intervals: [500] })
    .toBeGreaterThanOrEqual(1);
  const watchers = (await snap(page)).filter((r) => r.mode === 'watch' && r.goal === tower.id);
  for (const r of watchers) expect(Math.hypot(r.x - tower.x, r.z - tower.z)).toBeLessThan(4.2);
  await page.evaluate((id) => (window as unknown as { __engine: Handle }).__engine.focusObject(id), tower.id);
  await waitFrames(page, 90);
  await page.screenshot({ path: 'e2e/shots/32-landmark-crowd.png' });

  // The line empties as people are served.
  await expect.poll(async () => (await snap(page)).filter((r) => r.mode === 'queue' && r.goal === cafe.id).length, { timeout: 60_000, intervals: [1000] }).toBeLessThan(line.length + 1);
  expect(errors).toEqual([]);
});
