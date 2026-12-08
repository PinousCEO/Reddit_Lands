import { expect, test } from '@playwright/test';
import { openGame, waitFrames } from './helpers';
import { buildOwnedBuilding } from './ownedBuilding';

/** The island's clock and light, sound, name tags over businesses, and the daily gift. */

type SoundState = { started: boolean; muted: boolean; running: boolean; musicNotes: number; fxPlayed: number; track: string | null };
type W = { __sound: { state: () => SoundState; craft: (on: boolean) => void; isCrafting: () => boolean }; __engine: { getMood: () => string } };
const soundState = (page: import('@playwright/test').Page): Promise<SoundState> => page.evaluate(() => (window as unknown as W).__sound.state());

test('the light follows the island clock, and can be held at a time of day', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors = await openGame(page, 'adaptive=0&quality=medium&time=auto');
  const read = async (): Promise<number> => {
    // The dial shows no numbers; the hour it is drawn for is on the element.
    return Math.floor(Number(await page.getByTestId('clock').getAttribute('data-hour')) * 60);
  };
  await expect(page.getByTestId('clock')).not.toContainText(/\d/);
  await expect(page.getByTestId('clock-sky')).toBeVisible();
  // The dial follows island time (a real second is an island minute) and it runs.
  const t0 = await read();
  const real = ((Date.now() % (24 * 60_000)) / 60_000) * 60;
  expect(Math.min(Math.abs(t0 - real), 1440 - Math.abs(t0 - real))).toBeLessThan(4);
  await expect.poll(read, { timeout: 6000 }).not.toBe(t0);
  // The engine's light is the one for that hour.
  const expected = (h: number): string => (h >= 7.75 && h < 17.25 ? 'day' : (h >= 5.75 && h < 7.75) || (h >= 17.25 && h < 19.5) ? 'golden' : 'dusk');
  const hour = (await read()) / 60;
  const mood = await page.evaluate(() => (window as unknown as W).__engine.getMood());
  expect([expected(hour), expected((hour + 0.1) % 24)]).toContain(mood);
  await expect(page.getByTestId('clock-held')).toHaveCount(0);
  await waitFrames(page, 20);
  await page.screenshot({ path: 'e2e/shots/52-clock-auto.png' });

  // Hold it at golden hour, then let it run again.
  await page.getByTestId('clock').click();
  await expect(page.getByTestId('mood-auto')).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('mood-golden').click();
  await expect(page.getByTestId('clock-held')).toHaveText('Golden hour');
  await expect.poll(() => page.evaluate(() => (window as unknown as W).__engine.getMood())).toBe('golden');
  await waitFrames(page, 120);
  await page.screenshot({ path: 'e2e/shots/53-clock-held.png' });
  await page.getByTestId('mood-auto').click();
  await expect(page.getByTestId('clock-held')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('sound starts on the first touch, plays music and effects, and can be muted', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => window.localStorage.removeItem('islands.muted'));
  const errors = await openGame(page, 'adaptive=0&quality=low');
  // Nothing plays before the visitor touches the page.
  expect((await soundState(page)).started).toBe(false);
  await page.mouse.click(640, 300);
  await expect.poll(async () => (await soundState(page)).running).toBe(true);
  // The background song ("Cozy Game Loop") is read from the app and plays, not the generated fallback.
  await expect.poll(async () => (await soundState(page)).track, { timeout: 15000 }).toBe('playing');
  const n0 = (await soundState(page)).musicNotes;
  await expect.poll(async () => (await soundState(page)).musicNotes, { timeout: 8000 }).toBeGreaterThan(n0);
  // Something real happens (the ledger opens): an effect plays.
  const fx0 = (await soundState(page)).fxPlayed;
  await page.getByTestId('tool-ledger').click();
  await expect.poll(async () => (await soundState(page)).fxPlayed).toBeGreaterThan(fx0);
  await page.getByTestId('ledger-close').click();

  // While something is being made the workshop is heard, and it stops when the piece is done.
  expect(await page.evaluate(() => (window as unknown as W).__sound.isCrafting())).toBe(false);
  await page.evaluate(() => (window as unknown as W).__sound.craft(true));
  expect(await page.evaluate(() => (window as unknown as W).__sound.isCrafting())).toBe(true);
  await page.evaluate(() => (window as unknown as W).__sound.craft(false));
  expect(await page.evaluate(() => (window as unknown as W).__sound.isCrafting())).toBe(false);

  // Muting holds across a reload.
  await page.getByTestId('sound-toggle').click();
  expect((await soundState(page)).muted).toBe(true);
  await expect(page.getByTestId('sound-toggle')).toHaveAttribute('aria-pressed', 'false');
  const fx1 = (await soundState(page)).fxPlayed;
  await page.getByTestId('tool-ledger').click();
  await page.getByTestId('ledger-close').click();
  expect((await soundState(page)).fxPlayed).toBe(fx1);
  expect(errors).toEqual([]);
});

test('an open business carries its name over the door; the next day brings a gift', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const post = `amb-${Date.now()}`;
  const user = `g${Date.now() % 100000000}`;
  const headers = { 'x-dev-post': post, 'x-dev-user': user, 'x-dev-open-land': '1', 'Content-Type': 'application/json' };
  const bakery = await buildOwnedBuilding(page, headers, 'builtin:bakery');
  const opened = await page.request.post('/api/business/validate', { headers, data: { objectId: bakery.id, description: 'A bakery. We serve coffee and cake.' } });
  expect(opened.status()).toBe(200);

  const errors = await openGame(page, `adaptive=0&quality=medium&post=${post}&user=${user}`);
  await waitFrames(page, 60);
  const tag = page.getByTestId('place-tag');
  await expect(tag).toHaveCount(1);
  await expect(tag).toContainText('Bakery');
  await expect(tag).toContainText('Coffee');
  // It says whose it is.
  await expect(page.getByTestId('place-owner')).toHaveText('Yours');
  await expect(tag).toBeVisible();
  // It sits above the building on screen.
  const pos = await page.evaluate((id) => (window as unknown as { __engine: { screenPositionOf: (i: string) => { x: number; y: number } | null } }).__engine.screenPositionOf(id), bakery.id);
  const box = await tag.boundingBox();
  if (!pos || !box) throw new Error('missing');
  expect(Math.abs(box.x + box.width / 2 - pos.x)).toBeLessThan(40);
  expect(box.y + box.height).toBeLessThan(pos.y);
  await page.screenshot({ path: 'e2e/shots/54-place-tag.png' });
  // Keep the whole roof label readable when the roof projects behind the HUD.
  await page.evaluate((shop: { id: string; x: number; z: number }) => {
    const engine = (window as unknown as { __engine: {
      heightOfObject(id: string): number;
      screenAtTile(x: number, z: number, lift?: number, clip?: boolean): { x: number; y: number } | null;
      groundProjectionRevision: number;
    } }).__engine;
    const project = engine.screenAtTile.bind(engine);
    engine.screenAtTile = (x, z, lift, clip) => {
      if (x !== shop.x || z !== shop.z || lift !== engine.heightOfObject(shop.id) + 0.35) return project(x, z, lift, clip);
      const stats = document.querySelector('.stats')!.getBoundingClientRect();
      return { x: stats.x + stats.width / 2, y: stats.bottom + 24 };
    };
    engine.groundProjectionRevision++;
  }, bakery);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await waitFrames(page, 4);
    const geometry = await tag.evaluate(el => {
      const label = el.getBoundingClientRect(), visible = getComputedStyle(el).visibility === 'visible';
      const covered = Array.from(document.querySelectorAll('.stats,.dock')).some(control => {
        const r = control.getBoundingClientRect();
        return label.left < r.right && label.right > r.left && label.top < r.bottom && label.bottom > r.top;
      });
      return { visible, overlaps: visible && covered };
    });
    if (width === 1280) expect(geometry.visible).toBe(true);
    expect(geometry.overlaps).toBe(false);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(tag).toBeVisible();
  await expect(page.getByTestId('daily-gift')).toHaveCount(0);
  const before = Number((await page.getByTestId('purse-coins').innerText()).replace(/[^0-9]/g, ''));

  // A day later: opening the island brings the daily gift.
  await page.request.get('/dev/advance?hours=24');
  await page.reload();
  await page.waitForFunction(() => ((window as unknown as { __engine?: { frames: number } }).__engine?.frames ?? 0) > 20);
  const gift = page.getByTestId('daily-gift');
  await expect(gift).toBeVisible();
  await expect(gift).toContainText('+600');
  await expect(gift).toContainText('day 2 in a row');
  const after = Number((await page.getByTestId('purse-coins').innerText()).replace(/[^0-9]/g, ''));
  expect(after).toBeGreaterThanOrEqual(before + 600);
  await page.screenshot({ path: 'e2e/shots/55-daily-gift.png' });
  expect(errors).toEqual([]);
});

test('residents talk: dots from afar, real words up close, about the place they are at', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const post = `chat-${Date.now()}`;
  const user = `c${Date.now() % 100000000}`;
  const headers = { 'x-dev-post': post, 'x-dev-user': user, 'x-dev-open-land': '1', 'Content-Type': 'application/json' };
  const bakery = await buildOwnedBuilding(page, headers, 'builtin:bakery');
  // A bakery at the very top of its price range.
  const opened = await (await page.request.post('/api/business/validate', { headers, data: { objectId: bakery.id, description: 'A bakery. We sell cake.' } })).json();
  const offer = opened.business.report.approved[0];
  await page.request.post('/api/business/price', { headers, data: { objectId: bakery.id, offerId: offer.id, price: offer.priceRange[1] } });

  const errors = await openGame(page, `adaptive=0&quality=medium&post=${post}&user=${user}`);
  // From the whole-island view someone shows a bubble, but only dots can be read.
  const chatter = page.getByTestId('chatter');
  await expect.poll(() => page.getByTestId('say').count(), { timeout: 10_000 }).toBeGreaterThan(0);
  await expect(chatter).toHaveAttribute('data-near', 'false');
  await expect(page.getByTestId('say').first().locator('.say__dots')).toBeVisible();
  await expect(page.getByTestId('say').first().locator('.say__text')).toBeHidden();
  await page.screenshot({ path: 'e2e/shots/58-chatter-far.png' });

  // Over ten seconds: a few bubbles at a time, starting at different moments.
  const seen = new Set<string>();
  let most = 0;
  let changes = 0;
  let last = '';
  for (let i = 0; i < 40; i++) {
    const ids = await page.getByTestId('say').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.resident ?? ''));
    most = Math.max(most, ids.length);
    ids.forEach((id) => seen.add(id));
    const key = ids.join(',');
    if (key !== last) changes++;
    last = key;
    await page.waitForTimeout(250);
  }
  // Several people are talking, but never the whole island, and they started one after another.
  expect(most).toBeGreaterThanOrEqual(2);
  expect(most).toBeLessThanOrEqual(2);
  expect(seen.size).toBeGreaterThanOrEqual(2);
  expect(changes).toBeGreaterThanOrEqual(3);

  // Zoom in: the words fade in, in a bubble with a tail that sits right above the speaker.
  await page.mouse.move(640, 400);
  for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -240);
  await expect(chatter).toHaveAttribute('data-near', 'true');
  await expect.poll(() => page.locator('.say__text:visible').count(), { timeout: 12_000 }).toBeGreaterThan(0);
  const text = page.locator('.say__text:visible').first();
  expect((await text.innerText()).trim().length).toBeGreaterThan(5);
  const tail = await page.locator('.say__bubble').first().evaluate((el) => getComputedStyle(el, '::after').content);
  expect(tail).not.toBe('none');
  // Wait for a moment when a speaker is well inside the screen, and catch it.
  await expect
    .poll(
      async () => {
        const boxes = await page.locator('.say__bubble').evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ x: r.left, y: r.top, w: r.width })));
        return boxes.some((b) => b.x > 150 && b.x + b.w < 1130 && b.y > 110 && b.y < 620);
      },
      { timeout: 20_000 }
    )
    .toBe(true);
  await page.screenshot({ path: 'e2e/shots/59-chatter-near.png' });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await waitFrames(page, 5);
    for (let sample = 0; sample < 15; sample++) {
      const { boxes, overlapsHud } = await page.locator('.say__bubble:visible').evaluateAll(els => {
        const boxes = els.map(el => el.getBoundingClientRect().toJSON());
        const obstacles = Array.from(document.querySelectorAll('.stats,.dock,.tag,.place-tag'))
          .filter(node => getComputedStyle(node).visibility === 'visible').map(node => node.getBoundingClientRect()).filter(r => r.width && r.height);
        return { boxes, overlapsHud: boxes.some(b => obstacles.some(r => b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top)) };
      });
      expect(overlapsHud).toBe(false);
      expect(boxes.length).toBeLessThanOrEqual(width < 600 ? 1 : 2);
      if (boxes.length === 2) {
        const [a, b] = boxes;
        expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top).toBe(true);
      }
      await page.waitForTimeout(140);
    }
  }

  // The books the lines are written from say this bakery is at the top of its price range.
  const eco = (await (await page.request.get('/api/economy', { headers })).json()) as { economy: { places: { objectId: string; quality: number; offers: { price: number; dear: number }[] }[] } };
  const place = eco.economy.places.find((p) => p.objectId === bakery.id);
  expect(place?.offers[0].dear).toBe(1);
  expect(place?.offers[0].price).toBe(offer.priceRange[1]);
  expect(place?.quality).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('a buyer just under the island stats stays readable below the speaker', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  // Its own visitor: a returning player's daily gift would stand exactly where this speech is expected.
  await openGame(page, `quality=low&post=buyer-by-stats-${Date.now()}&user=listener${Date.now() % 100000000}&time=day`);
  await expect(page.getByTestId('island-stats')).toBeVisible();
  await page.evaluate(() => {
    const { __engine: engine, __game } = window as unknown as {
      __engine: {
        residentAt(i: number): { x: number; z: number; mode: string; goal: string | null } | null;
        screenAtTile(x: number, z: number, lift?: number, clip?: boolean): { x: number; y: number } | null;
      };
      __game: { getState(): { sayBuyer(id: number, text: string, mine: boolean): void } };
    };
    const read = engine.residentAt.bind(engine), project = engine.screenAtTile.bind(engine);
    engine.residentAt = i => i === 0 ? { x: 999, z: 999, mode: 'idle', goal: null } : read(i);
    engine.screenAtTile = (x, z, lift, clip) => {
      if (x !== 999) return project(x, z, lift, clip);
      const stats = document.querySelector('.stats')!.getBoundingClientRect();
      return { x: stats.x + stats.width / 2, y: stats.bottom + 14 };
    };
    __game.getState().sayBuyer(0, 'This is the new place I was telling you about.', true);
  });
  const speech = page.locator('.say--buyer.is-below .say__bubble');
  await expect(speech).toBeVisible();
  expect(await speech.evaluate(el => el.getBoundingClientRect().top > document.querySelector('.stats')!.getBoundingClientRect().bottom)).toBe(true);
});

test('two neighbours at the same counter take turns on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openGame(page, 'quality=low&post=neighbour-turns&time=day');
  // Hold two speakers at one counter so the frame-by-frame overlap and reply are reproducible.
  await page.evaluate(() => {
    type Person = { x: number; z: number; mode: string; goal: string };
    const { __game, __engine: engine } = window as unknown as {
      __game: { getState(): { island: { objects: { assetId: string; id: string; x: number; z: number }[] } } };
      __engine: { focusObject(id: string): void; residentsSnapshot(): Person[]; residentAt(i: number): Person | null };
    };
    const counter = __game.getState().island.objects.find(o => o.assetId === 'builtin:cafe')!;
    engine.focusObject(counter.id);
    const neighbours = [0, 0.35].map(dx => ({ x: counter.x + dx, z: counter.z, mode: 'queue', goal: counter.id }));
    engine.residentsSnapshot = () => neighbours;
    engine.residentAt = i => neighbours[i] ?? null;
  });
  const question = page.locator('.say__text:visible').filter({ hasText: 'Were you ahead of me?' });
  await expect(question).toBeVisible({ timeout: 42_000 });
  const who = await question.evaluate(el => el.closest<HTMLElement>('.say')!.dataset.resident);
  const answer = page.locator('.say__text:visible').filter({ hasText: "No, go on. I'm still deciding." });
  await expect(answer).toBeVisible({ timeout: 12_000 });
  await expect(question).toHaveCount(0);
  expect(await answer.evaluate(el => el.closest<HTMLElement>('.say')!.dataset.resident)).not.toBe(who);
  await expect(page.locator('.say__bubble:visible')).toHaveCount(1);
});

test('a sale is something you see: the buyer speaks at the shop, and the shop shows what its neighbours add', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const post = `buy-${Date.now()}`;
  const user = `y${Date.now() % 100000000}`;
  const headers = { 'x-dev-post': post, 'x-dev-user': user, 'x-dev-open-land': '1', 'Content-Type': 'application/json' };
  const cafe = await buildOwnedBuilding(page, headers, 'builtin:cafe');
  // The cafe stands by the fountain: open it at the lowest price so it sells quickly.
  const opened = await (await page.request.post('/api/business/validate', { headers, data: { objectId: cafe.id, description: 'A cafe. We serve coffee.' } })).json();
  const offer = opened.business.report.approved[0];
  await page.request.post('/api/business/price', { headers, data: { objectId: cafe.id, offerId: offer.id, price: offer.priceRange[0] } });

  const errors = await openGame(page, `adaptive=0&quality=medium&post=${post}&user=${user}`);
  await waitFrames(page, 40);
  // The roof tag carries no line about its neighbours: what they add is shown on the ground when the shop is tapped.
  await expect(page.getByTestId('place-boost')).toHaveCount(0);
  const eco0 = (await (await page.request.get('/api/economy', { headers })).json()) as { economy: { places: { objectId: string; boost: number; boostFrom: string[]; salesToday: number }[] } };
  const place0 = eco0.economy.places.find((p) => p.objectId === cafe.id);
  expect(place0?.boost).toBeGreaterThan(0);
  expect(place0?.boostFrom.length).toBeGreaterThan(0);
  // Tapped, the shop shows the same kind of range a bench or a landmark shows: ground, and a pin on what adds to it.
  await page.locator(`.place-tag[data-id="${cafe.id}"]`).click();
  const range = page.getByTestId('reach-effect');
  await expect(range).toHaveAttribute('data-role', 'receives');
  await expect(page.getByTestId('reach-boundary')).toHaveAttribute('d', /^M.*Z$/);
  await expect(page.getByTestId('reach-label')).toContainText(`Nearby pull +${place0!.boost}`);
  await expect(page.getByTestId('reach-label')).toContainText(place0!.boostFrom[0]);
  await waitFrames(page, 30);
  await page.screenshot({ path: 'e2e/shots/shop-reach.png' });
  await page.keyboard.press('Escape');
  await expect(range).toHaveCount(0);

  // Time passes; residents buy. Each sale is spoken by the buyer, in the "your shop" colour.
  const purchase = page.getByTestId('say-buyer').filter({ hasText: /coffee|liked the service/i }).locator('.say__bubble:visible').first();
  let spoke = false;
  for (let i = 0; i < 4 && !spoke; i++) {
    await page.request.get('/dev/advance?hours=0.5');
    await page.evaluate(() => (window as unknown as { __game: { getState: () => { pollEconomy: () => Promise<void> } } }).__game.getState().pollEconomy());
    // (The anchor itself has no size; the bubble inside it is what is seen.)
    spoke = await purchase
      .waitFor({ state: 'visible', timeout: 19_000 })
      .then(() => true)
      .catch(() => false);
  }
  expect(spoke).toBe(true);
  // Check the resident attached to this visible purchase, even if another person just spoke.
  const { mine, where, words } = await purchase.evaluate((bubble, shop: {x: number; z: number}) => {
    const anchor = bubble.parentElement!;
    const w = window as unknown as { __engine: { residentsSnapshot(): { x: number; z: number }[] } };
    const who = w.__engine.residentsSnapshot()[Number(anchor.dataset.resident)];
    return { mine: anchor.classList.contains('is-mine'), where: Math.hypot(who.x - shop.x, who.z - shop.z), words: bubble.textContent!.trim() };
  }, cafe);
  expect(mine).toBe(true);
  expect(where).toBeLessThan(3.2);
  expect(words.length).toBeGreaterThan(8);
  // It is about what was bought here, at this price or about this place.
  expect(/coffee|Cafe|coins|price|Bargain|cheap/i.test(words)).toBe(true);
  await page.screenshot({ path: 'e2e/shots/61-buyer-says.png' });
  const eco1 = (await (await page.request.get('/api/economy', { headers })).json()) as typeof eco0;
  expect(eco1.economy.places.find((p) => p.objectId === cafe.id)?.salesToday).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});
