// Build mode as a player sees it: own land with a few things on it, then a tap and a removal.
// Usage: node tools/build-shot.mjs  (dev server running) -> e2e/shots/repro/build-*.png
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

mkdirSync('e2e/shots/repro', { recursive: true });
const base = 'http://127.0.0.1:5173';
const user = `bs${Date.now() % 1000000}`;
let post = '';
let headers = {};
const api = async (path, body) => (await fetch(base + path, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers })).json();

// Find open grass by API (islands differ; try a few), take 5 x 4 there, pave part of it and put a few things on it.
let init = null;
let lot = null;
for (let attempt = 0; attempt < 12 && !lot; attempt++) {
  post = `bs-${Date.now()}-${attempt}`;
  headers = { 'Content-Type': 'application/json', 'x-dev-post': post, 'x-dev-user': user };
  init = await api('/api/init');
  const g = init.island.grid;
  const built = init.island.objects.filter((o) => !/tree|bush|rock/.test(o.assetId));
  for (let y = 5; y < g.h - 10 && !lot; y++)
    for (let x = 5; x < g.w - 10 && !lot; x++) {
      let ok = true;
      for (let yy = y; yy < y + 4 && ok; yy++) for (let xx = x; xx < x + 5 && ok; xx++) if (g.t[yy * g.w + xx] !== '1' || built.some((o) => Math.hypot(o.x - xx - 0.5, o.z - yy - 0.5) < 2.2)) ok = false;
      if (ok) lot = { x, y };
    }
}
if (!lot) throw new Error('no open grass on this island');
const land = await api('/api/land/buy', { revision: init.island.revision, x0: lot.x, y0: lot.y, w: 5, d: 4 });
if (!land.island) throw new Error('land: ' + JSON.stringify(land).slice(0, 200));

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)));
page.on('pageerror', (e) => errors.push('PAGE ' + String(e).slice(0, 200)));
await page.addInitScript(() => window.localStorage.setItem('islands.welcomed', '1'));
await page.goto(`${base}/game.html?post=${post}&user=${user}&adaptive=0&time=day`);
await page.waitForFunction(() => (window.__engine?.frames ?? 0) > 40, undefined, { timeout: 60000 });
const frames = async (k) => page.waitForFunction((t) => (window.__engine?.frames ?? 0) >= t, (await page.evaluate(() => window.__engine?.frames ?? 0)) + k, { timeout: 60000 });
await page.getByTestId('tool-build').click();
await frames(120);
const at = (tx, ty) => page.evaluate(([x, y]) => window.__engine.screenAtTile(x + 0.5, y + 0.5), [tx, ty]);

// Pave two rows with road and build on the road: a cottage, a bench, a lamp.
await page.getByTestId('tool-terrain').click();
await page.getByTestId('terrain-5').click();
for (let dx = 0; dx < 5; dx++)
  for (let dy = 0; dy < 2; dy++) {
    const p = await at(lot.x + dx, lot.y + dy);
    await page.mouse.click(p.x, p.y);
  }
await page.getByTestId('tool-objects').click();
const place = async (group, asset, dx, dy) => {
  await page.getByTestId(`group-${group}`).click();
  await page.getByTestId(`asset-${asset}`).click();
  const p = await at(lot.x + dx, lot.y + dy);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(250);
};
await place(0, 'builtin:cottage', 1, 0);
await place(2, 'builtin:bench', 3, 1);
await place(2, 'builtin:lamp', 4, 0);
await frames(60);
const count = await page.evaluate((u) => window.__game.getState().edit.state.objects.filter((o) => o.owner === undefined || true).length, user);
console.log('objects after placing on road:', count, '(island had', init.island.objects.length, ')');
await page.screenshot({ path: 'e2e/shots/repro/build-1-placing.png' });

// Tap the cottage: it wobbles. Catch it mid-wobble.
await page.getByTestId('tool-hand').click();
const c = await at(lot.x + 1.5, lot.y + 0.5);
await page.mouse.click(c.x, c.y - 20);
await page.waitForTimeout(120);
await page.screenshot({ path: 'e2e/shots/repro/build-2-tapped.png' });
await frames(60);
await page.screenshot({ path: 'e2e/shots/repro/build-3-selected.png' });
const sel = await page.evaluate(() => window.__game.getState().selected?.assetId ?? null);
console.log('selected:', sel);
console.log('console errors:', errors.length, errors.slice(0, 3));
await browser.close();
