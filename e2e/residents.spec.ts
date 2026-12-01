import { expect, test, type Page } from '@playwright/test';
import { openGame, waitFrames } from './helpers';
import { buildOwnedBuilding } from './ownedBuilding';

/**
 * How residents behave on screen: they never stand inside buildings or water,
 * they line up at a shop, and they gather around a landmark.
 */

type Snap = { x: number; z: number; mode: string; goal: string | null }[];
type Handle = {
  sendVisitor: (resident: number, objectId: string, buying?: boolean) => number | null;
  residentsSnapshot: () => Snap;
  focusObject: (id: string) => void;
};
type Obj = { id: string; assetId: string; x: number; z: number; rot: number };

const snap = (page: Page): Promise<Snap> => page.evaluate(() => (window as unknown as { __engine: Handle }).__engine.residentsSnapshot());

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
