// Generates a few machines as BUILDINGS on the running dev server (real OpenAI if .env has a key), renders them,
// and asks the business reviewer what a cola machine and a cafe sell and for how much.
// Usage: node tools/machine-check.mjs -> e2e/shots/repro/machine-sheet.png
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

mkdirSync('e2e/shots/repro', { recursive: true });
const base = 'http://127.0.0.1:5173';
const prompts = [
  ['Coke Vending Machine', [1, 1]],
  ['Coke Vending Machine', [2, 2]],
  ['아이스크림 자판기', [1, 1]],
  ['캡슐 뽑기 기계', [1, 1]],
  ['ATM', [1, 1]],
  ['a small coffee kiosk', [2, 2]],
];
const defs = [];
let n = 0;
for (const [prompt, footprint] of prompts) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'x-dev-post': `mc-${Date.now()}`, 'x-dev-user': `mc${Date.now() % 100000}${n++}` };
  const t0 = Date.now();
  const r = await (await fetch(`${base}/api/assets/create`, { method: 'POST', headers, body: JSON.stringify({ prompt, category: 'building', footprint }) })).json();
  if (!r.asset) {
    console.log(`"${prompt}": ERROR ${JSON.stringify(r).slice(0, 140)}`);
    continue;
  }
  const bp = r.asset.blueprint;
  console.log(`"${prompt}" ${footprint.join('x')} -> ${bp.volumes.length} walled volumes, site ${bp.site ? 'yes' : 'no'}, ${bp.details?.length ?? 0} details, ${Date.now() - t0} ms, build value ${r.asset.cost}`);
  defs.push({ ...r.asset, label: `${prompt} ${footprint.join('x')}` });
}
for (const text of ['Coke Vending Machine', '커피와 차를 파는 카페']) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'x-dev-post': `mc-biz-${Date.now()}`, 'x-dev-user': `mcb${n++}`, 'x-dev-open-land': '1' };
  const init = await (await fetch(`${base}/api/init`, { headers })).json();
  const shop = init.island.objects.find((o) => o.assetId === 'builtin:cafe');
  const r = await (await fetch(`${base}/api/business/validate`, { method: 'POST', headers, body: JSON.stringify({ objectId: shop.id, description: text }) })).json();
  console.log(`"${text}" sells: ${(r.business?.report.approved ?? []).map((o) => `${o.name} (${o.kind}) ${o.price}, allowed ${o.priceRange.join('-')}`).join(' | ') || JSON.stringify(r).slice(0, 120)}`);
}
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
await page.addInitScript(() => window.localStorage.setItem('islands.welcomed', '1'));
await page.goto(`${base}/game.html?post=mc-view-${Date.now()}&adaptive=0&quality=low&time=day`);
await page.waitForFunction(() => (window.__engine?.frames ?? 0) > 30, undefined, { timeout: 60000 });
const urls = await page.evaluate((list) => list.map((def) => window.__engine.previewAsset(def, 360)), defs);
const html = `<style>body{margin:0;padding:14px;background:#f4ead4;display:grid;grid-template-columns:repeat(6,1fr);gap:8px;font:12px sans-serif}figure{margin:0;background:#fbf4e4;border-radius:12px;text-align:center;padding-bottom:6px}img{width:100%}</style>${urls.map((u, i) => `<figure><img src="${u}"><figcaption>${defs[i].label}</figcaption></figure>`).join('')}`;
const sheet = await browser.newPage({ viewport: { width: 1500, height: 320 } });
await sheet.setContent(html);
await sheet.waitForTimeout(300);
await sheet.screenshot({ path: 'e2e/shots/repro/machine-sheet.png', fullPage: true });
await browser.close();
