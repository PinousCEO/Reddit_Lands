// Close-up of the island's rowboat from above, to check the hull against the water.
// Usage: node tools/boat-shot.mjs  (dev server running) -> e2e/shots/repro/boat.png
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

mkdirSync('e2e/shots/repro', { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
await page.goto(`http://127.0.0.1:5173/game.html?post=boat-${Date.now()}&adaptive=0&quality=high&time=day`);
await page.waitForFunction(() => (window.__engine?.frames ?? 0) > 40, undefined, { timeout: 60000 });
await page.getByTestId('welcome-go').click().catch(() => {});
const boat = await page.evaluate(() => window.__game.getState().island.objects.find((o) => o.assetId === 'builtin:boat'));
if (!boat) throw new Error('no boat on this island');
const info = await page.evaluate((b) => {
  const e = window.__engine;
  const keys = Object.getOwnPropertyNames(Object.getPrototypeOf(e)).filter((k) => /focus|look|zoom|camera|center|fly/i.test(k));
  return { keys, x: b.x, z: b.z };
}, boat);
console.log(JSON.stringify(info));
await page.evaluate((b) => {
  const e = window.__engine;
  if (typeof e.focusLand === 'function') e.focusLand([{ x0: Math.floor(b.x), y0: Math.floor(b.z) - 1, w: 1, d: 2 }]);
}, boat);
await page.waitForTimeout(2500);
for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -300);
await page.waitForTimeout(1500);
await page.screenshot({ path: 'e2e/shots/repro/boat.png' });
await browser.close();
