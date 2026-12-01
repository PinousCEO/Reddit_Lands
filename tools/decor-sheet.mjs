// Generates a set of different decorations on the running dev server (real OpenAI if .env has a key),
// prints the ground each takes and what it is for, and renders them side by side.
// Usage: node tools/decor-sheet.mjs -> e2e/shots/repro/decor-sheet.png
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

mkdirSync('e2e/shots/repro', { recursive: true });
const base = 'http://127.0.0.1:5173';
const prompts = ['Cake Shop 홍보물', '생선가게 간판', '나무 벤치', '피크닉 테이블', '꽃 수레', '빨간 우체통', '그네', '작은 연못', '호박 등불', '자전거 거치대', '과일 상자 더미', '풍선 아치'];
const defs = [];
let n = 0;
for (const prompt of prompts) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'x-dev-post': `ds-${Date.now()}`, 'x-dev-user': `ds${Date.now() % 100000}${n++}` };
  const t0 = Date.now();
  const r = await (await fetch(`${base}/api/assets/create`, { method: 'POST', headers, body: JSON.stringify({ prompt, category: 'decor', footprint: [2, 2] }) })).json();
  if (!r.asset) {
    console.log(`"${prompt}": ERROR ${JSON.stringify(r).slice(0, 140)}`);
    continue;
  }
  const shapes = {};
  for (const p of r.asset.recipe.parts) shapes[p.shape] = (shapes[p.shape] ?? 0) + 1;
  console.log(`"${prompt}" -> ${r.asset.footprint.join(' x ')} tiles, use ${r.asset.amenity}, ${Date.now() - t0} ms, shapes ${JSON.stringify(shapes)}`);
  defs.push(r.asset);
}
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
await page.addInitScript(() => window.localStorage.setItem('islands.welcomed', '1'));
await page.goto(`${base}/game.html?post=ds-view-${Date.now()}&adaptive=0&quality=low&time=day`);
await page.waitForFunction(() => (window.__engine?.frames ?? 0) > 30, undefined, { timeout: 60000 });
const urls = await page.evaluate((list) => list.map((def) => window.__engine.previewAsset(def, 300)), defs);
const html = `<style>body{margin:0;padding:14px;background:#f4ead4;display:grid;grid-template-columns:repeat(6,1fr);gap:8px;font:12px sans-serif}figure{margin:0;background:#fbf4e4;border-radius:12px;text-align:center;padding-bottom:6px}img{width:100%}</style>${urls.map((u, i) => `<figure><img src="${u}"><figcaption>${defs[i].prompt} · ${defs[i].footprint.join('x')} · ${defs[i].amenity}</figcaption></figure>`).join('')}`;
const sheet = await browser.newPage({ viewport: { width: 1380, height: 560 } });
await sheet.setContent(html);
await sheet.waitForTimeout(300);
await sheet.screenshot({ path: 'e2e/shots/repro/decor-sheet.png', fullPage: true });
await browser.close();
