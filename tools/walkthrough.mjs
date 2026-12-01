// A full play-through against the running dev server (real OpenAI if .env has
// a key), as a new player would do it, with a screenshot at each step and
// every console error collected. Usage: node tools/walkthrough.mjs [phone]
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const phone = process.argv[2] === 'phone';
const OUT = `e2e/shots/walk${phone ? '-phone' : ''}`;
mkdirSync(OUT, { recursive: true });
const user = `walk${Date.now() % 1000000}`;
const post = `walk-${Date.now()}`;
const base = 'http://127.0.0.1:5173';
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 }, hasTouch: phone, isMobile: phone });
const errors = [];
const findings = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)));
page.on('pageerror', (e) => errors.push('PAGE ' + String(e).slice(0, 200)));
let n = 0;
const shot = async (name) => page.screenshot({ path: `${OUT}/${String(++n).padStart(2, '0')}-${name}.png` });
const step = async (name, fn) => {
  const t0 = Date.now();
  try {
    await fn();
    console.log(`ok   ${name} (${Date.now() - t0}ms)`);
  } catch (e) {
    findings.push(`${name}: ${String(e).split('\n')[0].slice(0, 220)}`);
    console.log(`FAIL ${name}: ${String(e).split('\n')[0].slice(0, 220)}`);
  }
  await shot(name.replace(/[^a-z0-9]+/gi, '-').toLowerCase());
};
const frames = async (k) => page.waitForFunction((t) => (window.__engine?.frames ?? 0) >= t, (await page.evaluate(() => window.__engine?.frames ?? 0)) + k, { timeout: 60000 });
const tileMap = () =>
  page.evaluate(() => {
    const e = window.__engine;
    const best = {};
    const w = window.innerWidth;
    const h = window.innerHeight;
    for (let sy = Math.round(h * 0.16); sy < h * 0.72; sy += 5)
      for (let sx = 20; sx < w - 20; sx += 5) {
        const g = e.groundAt(sx, sy);
        if (!g) continue;
        const key = `${Math.floor(g.x)},${Math.floor(g.z)}`;
        const err = Math.hypot(g.x - Math.floor(g.x) - 0.5, g.z - Math.floor(g.z) - 0.5);
        if (!best[key] || err < best[key].err) best[key] = { sx, sy, err };
      }
    return best;
  });
const drag = async (a, b) => {
  await page.mouse.move(a.sx, a.sy);
  await page.mouse.down();
  await page.mouse.move((a.sx + b.sx) / 2, (a.sy + b.sy) / 2, { steps: 5 });
  await page.mouse.move(b.sx, b.sy, { steps: 5 });
  await page.mouse.up();
};

let lot = null;
let map = null;
/** A 5 x 5 block of open grass that is fully on screen, well away from buildings. */
const findLot = async () => {
  const island = await page.evaluate(() => window.__game.getState().island);
  map = await tileMap();
  const structures = island.objects.filter((o) => !/tree|bush|rock/.test(o.assetId));
  for (const key of Object.keys(map)) {
    const [tx, ty] = key.split(',').map(Number);
    let ok = tx > 3 && ty > 3;
    for (let y = ty; y < ty + 5 && ok; y++)
      for (let x = tx; x < tx + 5 && ok; x++) {
        if (island.grid.t[y * island.grid.w + x] !== '1' || !map[`${x},${y}`]) ok = false;
        if (structures.some((o) => Math.hypot(o.x - x - 0.5, o.z - y - 0.5) < 2.4)) ok = false;
      }
    if (ok) return { x: tx, y: ty };
  }
  return null;
};
// Islands are random: take the first one that has such a block in view.
for (let attempt = 0; attempt < 8 && !lot; attempt++) {
  await page.goto(`${base}/game.html?post=${post}-${attempt}&user=${user}&adaptive=0`);
  await page.waitForFunction(() => (window.__engine?.frames ?? 0) > 30, undefined, { timeout: 60000 });
  lot = await findLot();
  if (!lot) console.log(`     island ${attempt}: no open 5x5 in view, trying another`);
}

await step('welcome and guide', async () => {
  await page.getByTestId('welcome-go').click();
  if (phone) await page.getByTestId('guide-open').click();
  const text = await page.getByTestId('guide-land').innerText();
  if (!/25 tiles/.test(text)) throw new Error('guide does not mention 25 free tiles: ' + text);
});

await step('claim 5x3 free', async () => {
  await page.getByTestId('guide-go').click();
  await frames(30);
  map = await tileMap();
  if (!lot) throw new Error('no 5x5 open grass on screen');
  await drag(map[`${lot.x},${lot.y}`], map[`${lot.x + 4},${lot.y + 2}`]);
  const size = await page.getByTestId('land-size').innerText();
  const price = await page.getByTestId('land-price').innerText();
  if (size.replace(/\s/g, '') !== '5×3' || price !== 'Free') throw new Error(`quote ${size} / ${price}`);
  await page.getByTestId('land-buy').click();
  await page.getByTestId('tool-terrain').waitFor();
});

await step('claim 5x2 more, still free', async () => {
  await frames(120);
  map = await tileMap();
  await page.getByTestId('tool-land').click();
  await drag(map[`${lot.x},${lot.y + 3}`], map[`${lot.x + 4},${lot.y + 4}`]);
  const price = await page.getByTestId('land-price').innerText();
  if (price !== 'Free') throw new Error(`second piece of the 25 free tiles is priced: ${price}`);
  await page.getByTestId('land-buy').click();
  await page.getByTestId('tool-terrain').waitFor();
  const coins = await page.evaluate(() => window.__game.getState().wallet.balance);
  if (coins !== 5000) throw new Error(`coins after two free purchases: ${coins}`);
});

let assetName = '';
await step('create a flower shop with the real generator', async () => {
  await frames(120);
  map = await tileMap();
  await page.getByTestId('tool-objects').click();
  await page.getByTestId('asset-create').click();
  await drag(map[`${lot.x + 1},${lot.y + 1}`], map[`${lot.x + 3},${lot.y + 2}`]);
  await page.getByTestId('studio').waitFor({ timeout: 8000 });
  await page.getByTestId('create-prompt').fill('Flower Shop');
  const mock = await page.getByTestId('mock-note').count();
  console.log(`     generator: ${mock ? 'MOCK (no OpenAI key in this server)' : 'real OpenAI'}`);
  await page.getByTestId('create-go').click();
  await page.getByTestId('studio-working').waitFor({ timeout: 4000 }).catch(() => {});
  const crafting = await page.evaluate(() => window.__sound?.isCrafting?.() ?? null);
  console.log(`     sound while making: ${crafting}`);
  await page.getByTestId('studio-name').waitFor({ timeout: 40000 });
  assetName = await page.getByTestId('studio-name').innerText();
  const cost = await page.getByTestId('edit-cost').innerText();
  if (cost !== 'No cost yet') throw new Error(`placing my own creation costs Coins: ${cost}`);
});

await step('rotate it twice from the studio card', async () => {
  const rot = () => page.evaluate(() => window.__game.getState().edit.state.objects.filter((o) => !o.assetId.startsWith('builtin:')).pop()?.rot);
  const r0 = await rot();
  await page.getByTestId('studio-rotate').click();
  await page.waitForTimeout(400);
  const r1 = await rot();
  await page.getByTestId('studio-rotate').click();
  await page.waitForTimeout(400);
  const r2 = await rot();
  if (r1 === r0 || r2 === r1) throw new Error(`rotation stuck: ${r0} -> ${r1} -> ${r2}`);
  await frames(40);
});

await step('keep building: it is selected with controls around it', async () => {
  await page.getByTestId('studio-finish').click();
  await page.getByTestId('obj-rotate').waitFor({ timeout: 4000 });
  await frames(30);
});

let shopId = '';
await step('save: saving notice, then saved, and it opens by itself', async () => {
  await page.keyboard.press('Escape');
  await page.getByTestId('edit-save').click();
  await page.getByTestId('saved').waitFor({ timeout: 30000 });
  const eco = await page.evaluate(async () => {
    await window.__game.getState().pollEconomy();
    const s = window.__game.getState();
    return s.economy.places.filter((p) => p.operatorId === s.viewer.userId);
  });
  if (eco.length !== 1) throw new Error(`my places in the books: ${eco.length}`);
  shopId = eco[0].objectId;
  console.log(`     opened as "${eco[0].label}" selling ${eco[0].offers.map((o) => `${o.name} @${o.price}`).join(', ') || 'NOTHING'}; seats ${eco[0].capacity}; nearby pull +${eco[0].boost} ${eco[0].boostFrom.join('/')}`);
  if (eco[0].offers.length === 0) throw new Error('the Flower Shop sells nothing after saving');
  const coins = await page.evaluate(() => window.__game.getState().wallet.balance);
  if (coins < 500) throw new Error(`coins dropped to ${coins} although land, creation placement and fittings are free`);
});

await step('name tag over the shop says it is mine', async () => {
  await frames(60);
  const owner = await page.getByTestId('place-owner').first().innerText();
  if (owner !== 'Yours') throw new Error(`owner on tag: ${owner}`);
});

await step('open the business sheet: floor plan, scores with reasons', async () => {
  await page.evaluate((id) => window.__game.getState().openBusiness(id), shopId);
  await page.getByTestId('biz-floor').waitFor();
  const rows = await page.locator('[data-testid^="floor-row-"]').allInnerTexts();
  console.log(`     floor: ${rows.join(' | ').replace(/\n/g, ' ')}`);
  if (rows.length === 0) throw new Error('nothing fitted on the floor');
  if ((await page.locator('.bz-facilities').count()) > 0) throw new Error('manual fittings list is back');
  await page.getByTestId('score-attraction').hover();
  await page.getByTestId('why-attraction').waitFor({ state: 'visible', timeout: 3000 });
});

await step('change the price with the slider and confirm', async () => {
  const slider = page.locator('[data-testid^="price-range-"]').first();
  await slider.scrollIntoViewIfNeeded();
  const id = (await slider.getAttribute('data-testid')).replace('price-range-', '');
  const min = await slider.getAttribute('min');
  const box = await slider.boundingBox();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 2, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  if ((await slider.inputValue()) !== min) throw new Error(`slider did not follow the drag to the minimum (${await slider.inputValue()} vs ${min})`);
  await page.getByTestId(`price-set-${id}`).click();
  await page.getByTestId(`price-saved-${id}`).waitFor({ timeout: 8000 });
  await page.getByTestId('business-close').click();
});

await step('time passes: a resident comes to the shop, buys, and says so', async () => {
  let heard = '';
  for (let i = 0; i < 6 && !heard; i++) {
    await fetch(`${base}/dev/advance?hours=0.05`);
    await page.evaluate(() => window.__game.getState().pollEconomy());
    const bubble = page.locator('.say--buyer .say__bubble').first();
    if (await bubble.waitFor({ state: 'visible', timeout: 19000 }).then(() => true).catch(() => false)) heard = (await bubble.innerText()).trim();
  }
  if (!heard) {
    const d = await page.evaluate((id) => {
      const st = window.__game.getState();
      const p = st.economy.places.find((x) => x.objectId === id);
      const people = window.__engine.residentsSnapshot();
      const shop = st.island.objects.find((o) => o.id === id);
      return { sales: p?.salesToday, visitors: p?.visitorsToday, said: st.buyerSays.length, recent: st.economy.recent.filter((v) => v.objectId === id).length, heading: people.filter((q) => q.goal === id).map((q) => `${q.mode}@${Math.hypot(q.x - shop.x, q.z - shop.z).toFixed(1)}`) };
    }, shopId);
    throw new Error('no buyer spoke after 18 island minutes at the lowest price: ' + JSON.stringify(d));
  }
  console.log(`     buyer said: "${heard}"`);
  const where = await page.evaluate((id) => {
    const st = window.__game.getState();
    const people = window.__engine.residentsSnapshot();
    const shop = st.island.objects.find((o) => o.id === id);
    const last = st.buyerSays[st.buyerSays.length - 1];
    const who = last ? people[last.resident % people.length] : null;
    return who && shop ? Math.hypot(who.x - shop.x, who.z - shop.z) : -1;
  }, shopId);
  console.log(`     buyer stood ${where.toFixed(1)} tiles from the shop`);
  if (where < 0 || where > 3.5) throw new Error(`buyer spoke ${where.toFixed(1)} tiles away from the shop`);
  const sales = await page.evaluate((id) => window.__game.getState().economy.places.find((p) => p.objectId === id)?.salesToday, shopId);
  console.log(`     sales today: ${sales}`);
});

await step('zoom in: residents talk in bubbles that do not overlap', async () => {
  const w = phone ? 195 : 640;
  if (!phone) {
    await page.mouse.move(w, 400);
    for (let i = 0; i < 7; i++) await page.mouse.wheel(0, -240);
  }
  let worst = 0;
  let seen = 0;
  for (let i = 0; i < 40; i++) {
    const rects = await page.locator('.say:not(.is-crowded) .say__bubble').evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0).map((r) => [r.left, r.top, r.right, r.bottom]));
    seen = Math.max(seen, rects.length);
    for (let a = 0; a < rects.length; a++)
      for (let b = a + 1; b < rects.length; b++) {
        const ox = Math.min(rects[a][2], rects[b][2]) - Math.max(rects[a][0], rects[b][0]);
        const oy = Math.min(rects[a][3], rects[b][3]) - Math.max(rects[a][1], rects[b][1]);
        if (ox > 0 && oy > 0) worst = Math.max(worst, Math.min(ox, oy));
      }
    await page.waitForTimeout(250);
  }
  console.log(`     most bubbles at once: ${seen}; worst overlap seen: ${Math.round(worst)}px`);
  if (seen === 0) throw new Error('nobody talked in ten seconds');
  if (worst > 6) throw new Error(`bubbles overlapped by ${Math.round(worst)}px`);
});

await step('clock, sound and stats are on screen', async () => {
  const time = await page.getByTestId('clock-time').innerText();
  const snd = await page.evaluate(() => window.__sound.state());
  const stats = await page.getByTestId('island-stats').innerText().catch(() => '(hidden)');
  console.log(`     clock ${time}; sound running=${snd.running} notes=${snd.musicNotes} fx=${snd.fxPlayed}; stats ${stats.replace(/\n/g, ' ')}`);
  if (!snd.running || snd.musicNotes === 0) throw new Error('music is not playing');
});

console.log(`\nasset: ${assetName}`);
console.log(`console errors: ${errors.length}${errors.length ? '\n  ' + [...new Set(errors)].slice(0, 6).join('\n  ') : ''}`);
console.log(`findings: ${findings.length}${findings.length ? '\n  ' + findings.join('\n  ') : ''}`);
await browser.close();
