import { expect, test, type Page } from '@playwright/test';
import type { CreateAssetResponse, InitResponse } from '../src/shared/api/contracts';
import { getBuiltinAsset, registerAssets } from '../src/shared/assets/catalog';
import { placeObject } from '../src/shared/world/editor';
import { canClaim } from '../src/shared/world/land';
import { decodeGrid } from '../src/shared/world/terrain';
import { openGame, waitFrames } from './helpers';
import { buildOwnedBuilding, clickBuilding } from './ownedBuilding';

/** The Business Compiler through the real UI: facilities -> description -> license -> prices. */

const openBuilding = async (page: Page, post: string, assetId: string, user?: string): Promise<string> => {
  const headers = { 'x-dev-post': post, 'x-dev-open-land': '1', ...(user ? { 'x-dev-user': user } : {}) };
  const obj = await buildOwnedBuilding(page, headers, assetId);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openGame(page, `adaptive=0&quality=medium&post=${post}${user ? `&user=${user}` : ''}`);
  await waitFrames(page, 15);
  await clickBuilding(page, obj.id);
  await page.getByTestId('open-business').click();
  await expect(page.getByTestId('business')).toBeVisible();
  return obj.id;
};

const buildOnPrivatePlot = async (page: Page, post: string, owner: string, assetId = 'builtin:cafe'): Promise<string> => {
  const headers = { 'x-dev-post': post, 'x-dev-user': owner };
  const { island }: InitResponse = await (await page.request.get('/api/init', { headers })).json();
  const state = { grid: decodeGrid(island.grid), objects: island.objects };
  const [w, d] = getBuiltinAsset(assetId)!.footprint;
  const id = 'private-placement';
  const findPlot = () => {
    for (let y0 = 3; y0 < island.grid.h - d; y0++) {
      for (let x0 = 3; x0 < island.grid.w - w; x0++) {
        const rect = { x0, y0, w, d };
        if (!canClaim(island.grid.w, island.objects, island.claims ?? [], rect, 't2_' + owner).ok) continue;
        const placed = placeObject(state, { id, assetId, x0, y0, quarterTurns: 0 });
        if (placed) return { rect, objects: placed.objects };
      }
    }
    throw new Error('No buildable plot');
  };
  const { rect, objects } = findPlot();
  const lot = await page.request.post('/api/land/buy', { headers, data: { revision: island.revision, ...rect } });
  expect(lot.ok()).toBe(true);
  const revision = (await lot.json()).island.revision;
  const saved = await page.request.post('/api/island/save', { headers, data: { revision, grid: island.grid, objects } });
  expect(saved.ok()).toBe(true);
  return id;
};

const visitBuilding = async (page: Page, post: string, user: string, id: string): Promise<InitResponse> => {
  await page.bringToFront();
  await openGame(page, `land=1&quality=medium&adaptive=0&post=${post}&user=${user}`);
  await page.evaluate(id => (window as unknown as { __engine: { focusObject(id: string): void } }).__engine.focusObject(id), id);
  await waitFrames(page, 60);
  await clickBuilding(page, id);
  const init = await page.request.get('/api/init', { headers: { 'x-dev-post': post, 'x-dev-user': user } });
  expect(init.ok()).toBe(true);
  return init.json();
};

const expectVisitorSummary = async (page: Page, owner: string | null) => {
  const summary = page.getByTestId('building-summary');
  await expect(summary).toBeVisible();
  await expect(summary.getByTestId('card-owner')).toHaveText(owner ? `u/${owner}` : 'The village');
  await expect(page.getByTestId('business')).toHaveCount(0);
  await expect(page.getByTestId('open-business')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^(Open shop|Open for business|Prices|Visitors)$/ })).toHaveCount(0);
  await expect(page.getByTestId('building-sale-open')).toHaveCount(0);
  return summary;
};

test('a natural history museum owner sets paid or free admission and hires staff from the building', async ({ page }) => {
  const stamp = Date.now().toString(36), post = 'museum-' + stamp, owner = 'curator_' + stamp;
  const headers = { 'x-dev-post': post, 'x-dev-user': owner };
  const made = await page.request.post('/api/assets/create', { headers, data: {
    prompt: '자연 박물관', footprint: [3, 2], daily: true,
  } });
  expect(made.ok(), await made.text()).toBe(true);
  const { asset }: CreateAssetResponse = await made.json();
  registerAssets([asset]);
  const id = await buildOnPrivatePlot(page, post, owner, asset.id);
  await page.setViewportSize({ width: 390, height: 740 });
  const checkPanel = async () => {
    const body = page.locator('.bz-body');
    const size = await body.evaluate(el => [el.scrollWidth, el.clientWidth, el.scrollLeft]);
    expect(size[0]).toBe(size[1]);
    expect(size[2]).toBe(0);
    await expect(page.getByTestId('venue-tickets').getByRole('slider')).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('grow-hire')).toBeInViewport({ ratio: 1 });
  };
  const openManagement = async () => {
    await visitBuilding(page, post, owner, id);
    const manage = page.getByRole('button', { name: 'Tickets', exact: true });
    await expect(manage).toBeInViewport();
    await manage.click();
    await expect(page.getByTestId('venue-tickets')).toBeInViewport();
    await expect(page.getByTestId('grow-hire')).toBeInViewport();
    await checkPanel();
  };
  const tickets = page.getByTestId('venue-tickets');
  const slider = tickets.getByRole('slider');
  await openManagement();
  await expect(slider).toBeVisible();
  expect(Number(await slider.inputValue())).toBeGreaterThan(0);
  await page.screenshot({ path: 'e2e/shots/museum-ticket-staff-phone.png', animations: 'disabled' });
  await page.getByRole('button', { name: 'Free entry', exact: true }).click();
  await expect(tickets.getByText('Price saved')).toBeVisible();
  await page.getByTestId('grow-hire').click();
  await expect(page.getByTestId('grow-staff')).toHaveText('1 / 3');
  await checkPanel();

  await visitBuilding(page, post, 'visitor_' + stamp, id);
  const summary = await expectVisitorSummary(page, owner);
  await expect(summary.getByTestId('visitor-tickets')).toContainText('Free entry');
  await expect(page.getByTestId('grow-hire')).toHaveCount(0);
  await openManagement();
  await expect(slider).toHaveValue('0');
  await expect(page.getByTestId('grow-staff')).toHaveText('1 / 3');
  await slider.fill('7');
  await tickets.getByRole('button', { name: /Set price to/ }).click();
  await expect(tickets.getByText('Price saved')).toBeVisible();
  await page.getByTestId('grow-fire').click();
  await expect(page.getByTestId('grow-staff')).toHaveText('0 / 3');
  await visitBuilding(page, post, 'visitor_' + stamp, id);
  await expect(page.getByTestId('visitor-tickets').locator('dd')).toHaveText('7');
});

for (const [kind, prompt, category] of [['cafe', '대형 오션뷰 카페', 'building'], ['sign', '우리 가게 홍보물', 'decor']]) {
  test(`an owner can remove a saved Studio ${kind} from the island and keep its design`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const stamp = Date.now().toString(36);
    const post = `remove-${stamp}`, owner = `owner_${stamp}`;
    const headers = { 'x-dev-post': post, 'x-dev-user': owner };
    const made = await page.request.post('/api/assets/create', { headers, data: {
      prompt, footprint: [2, 2], daily: true,
    } });
    expect(made.ok()).toBe(true);
    const { asset }: CreateAssetResponse = await made.json();
    expect(asset.category).toBe(category);
    registerAssets([asset]);
    const id = await buildOnPrivatePlot(page, post, owner, asset.id);
    const init = async (): Promise<InitResponse> => (await page.request.get('/api/init', { headers })).json();

    await page.setViewportSize({ width: 390, height: 780 });
    await visitBuilding(page, post, `guest_${stamp}`, id);
    await expect(page.getByTestId('act-remove')).toHaveCount(0);
    const summary = await expectVisitorSummary(page, owner);
    await summary.getByRole('button', { name: 'Write in the guestbook' }).click();
    const writer = page.getByRole('dialog', { name: 'Write in the guestbook' });
    await writer.getByRole('textbox', { name: 'Your public note' }).fill('A note for this Studio ' + kind);
    await writer.getByRole('button', { name: 'Sign the guestbook' }).click();
    await expect(summary.getByRole('status')).toContainText('You signed the guestbook.');
    await summary.getByRole('button', { name: 'Read guestbook' }).click();
    await expect(page.getByTestId('parcel-guestbook')).toContainText('A note for this Studio ' + kind);

    const before = await visitBuilding(page, post, owner, id);
    const remove = page.getByTestId('act-remove');
    await expect(remove).toBeInViewport();
    await page.screenshot({ path: `e2e/shots/remove-studio-${kind}.png`, animations: 'disabled' });
    await remove.click();
    await expect(page.getByTestId('edit-undo')).toBeEnabled();
    expect((await init()).island.revision).toBe(before.island.revision);
    await page.getByTestId('edit-undo').click();
    await expect(page.getByTestId('edit-redo')).toBeEnabled();
    await expect(page.getByTestId('edit-save')).toHaveText('Done');
    await page.getByTestId('edit-redo').click();
    await expect(page.getByTestId('edit-save')).toHaveText('Save');
    await page.getByTestId('edit-cancel').click();
    await expect(page.getByTestId('editor')).toHaveCount(0);
    expect((await init()).island.objects.some(o => o.id === id)).toBe(true);

    await visitBuilding(page, post, owner, id);
    await remove.click();
    await page.getByTestId('edit-save').click();
    await expect(page.getByTestId('editor')).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('tool-build')).toBeVisible();
    const after = await init();
    expect(after.island.objects.some(o => o.id === id)).toBe(false);
    expect(after.economy.places.some(p => p.objectId === id)).toBe(false);
    expect(after.island.claims).toEqual(before.island.claims);
    expect(after.owned).toContain(asset.id);
    await page.getByTestId('tool-market').click();
    await page.getByTestId('market-tab-mine').click();
    await expect(page.getByTestId(`mine-${asset.id}`)).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test('visitors see building earnings on the first click, before and after its owner opens for business', async ({ page }) => {
  const stamp = Date.now().toString(36);
  const post = `biz-private-${stamp}`;
  const owner = `Seaside_${stamp.slice(-5)}`;
  const guest = `guest_${stamp}`;
  const id = await buildOnPrivatePlot(page, post, owner);
  await visitBuilding(page, post, guest, id);
  const summary = await expectVisitorSummary(page, owner);
  await expect(summary.getByTestId('building-revenue')).toContainText('0');
  await expect(summary.getByTestId('building-sale-buy')).toHaveCount(0);
  // An old management shortcut opened for this object still resolves to the public card.
  await page.evaluate(id => (window as unknown as { __game: { getState(): { openBusiness(id: string): void } } }).__game.getState().openBusiness(id), id);
  await expectVisitorSummary(page, owner);

  await visitBuilding(page, post, owner, id);
  await page.getByRole('button', { name: 'Open shop', exact: true }).click();
  await page.getByTestId('biz-text').fill('We serve coffee and cake.');
  await page.getByRole('button', { name: 'Open for business', exact: true }).click();
  await expect(page.getByTestId('offer-drink')).toContainText('Coffee');
  expect((await page.request.get('/dev/advance?hours=6')).ok()).toBe(true);
  const state = await visitBuilding(page, post, guest, id);
  const place = state.economy.places.find(p => p.objectId === id)!;
  await expectVisitorSummary(page, owner);
  await expect(summary.getByTestId('building-revenue')).toContainText(place.revenueToday.toLocaleString('en-US'));
  const net = (await summary.getByTestId('building-profit').innerText()).replace(/−/g, '-').replace(/[^\d-]/g, '');
  expect(Number(net)).toBe(place.netToday);
  await expect(page.getByTestId('building-sale-buy')).toHaveCount(0);
  await page.screenshot({ path: 'e2e/shots/business-visitor.png', animations: 'disabled' });
});

test('a new resident clicking the village bakery gets earnings without a claim, purchase or management action', async ({ page }) => {
  const stamp = Date.now().toString(36);
  const post = `biz-founder-${stamp}`;
  const visitor = `guest_${stamp}`;
  const headers = { 'x-dev-post': post, 'x-dev-user': visitor };
  const init: InitResponse = await (await page.request.get('/api/init', { headers })).json();
  const bakery = init.island.objects.find(o => o.assetId === 'builtin:bakery' && !o.owner)!;
  await visitBuilding(page, post, visitor, bakery.id);
  const summary = await expectVisitorSummary(page, null);
  await expect(summary.getByTestId('building-revenue')).toHaveText('0');
  await expect(summary.getByTestId('building-profit')).toHaveText('0');
  await summary.getByRole('button', { name: 'Write in the guestbook' }).click();
  const writer = page.getByRole('dialog', { name: 'Write in the guestbook' });
  await writer.getByRole('textbox', { name: 'Your public note' }).fill('Hello to the village!');
  await writer.getByRole('button', { name: 'Sign the guestbook' }).click();
  await expect(summary.getByRole('status')).toContainText('You signed the guestbook.');
  await expect(page.getByText('Unclaimed village building', { exact: true })).toHaveCount(0);
  await expect(page.getByTestId('object-actions')).toHaveCount(0);
  await expect(page.getByTestId('building-sale-buy')).toHaveCount(0);
  await page.evaluate(id => (window as unknown as { __game: { getState(): { openBusiness(id: string): void } } }).__game.getState().openBusiness(id), bakery.id);
  await expectVisitorSummary(page, null);
  await expect(page.getByText('Unclaimed village building', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: 'e2e/shots/village-building-visitor.png', animations: 'disabled' });
});

test('only a listed building can be bought, at its posted price, and the land stays with the seller', async ({ page, context }) => {
  const stamp = Date.now().toString(36);
  const post = `biz-resale-${stamp}`;
  const owner = `Harbor_${stamp.slice(-5)}`;
  const buyer = `Elm_${stamp.slice(-5)}`;
  const id = await buildOnPrivatePlot(page, post, owner);
  const guest = await context.newPage();
  const initial = await visitBuilding(page, post, owner, id);
  await page.getByTestId('act-info').click();
  await expect(page.getByTestId('building-sale-open')).toBeVisible();
  const beforeBuyer = await visitBuilding(guest, post, buyer, id);
  const initialBalance = initial.wallet!.balance;
  const buyerBalance = beforeBuyer.wallet!.balance;
  await expectVisitorSummary(guest, owner);
  await expect(guest.getByTestId('building-sale-buy')).toHaveCount(0);
  await page.bringToFront();
  const refresh = async (tab: Page) => {
    await tab.bringToFront();
    await tab.evaluate(() => (window as unknown as { __game: { getState(): { pollEconomy(): Promise<void> } } }).__game.getState().pollEconomy());
  };
  const listAt = async (price: number) => {
    await page.getByTestId('building-sale-open').click();
    await page.getByTestId('building-sale-price').fill(String(price));
    await page.getByTestId('building-sale-list').click();
    await expect(page.getByTestId('building-sale-cancel')).toBeVisible();
  };
  await listAt(800);
  await refresh(guest);
  await expect(guest.getByTestId('building-sale-buy')).toContainText('800');
  await page.bringToFront();
  await page.getByTestId('building-sale-cancel').click();
  await expect(page.getByTestId('building-sale-cancel')).toHaveCount(0);
  await refresh(guest);
  await expectVisitorSummary(guest, owner);
  await expect(guest.getByTestId('building-sale-buy')).toHaveCount(0);

  const price = 650;
  await page.bringToFront();
  await listAt(price);
  await refresh(guest);
  await expectVisitorSummary(guest, owner);
  const buy = guest.getByTestId('building-sale-buy');
  await expect(buy).toContainText(String(price));
  await guest.screenshot({ path: 'e2e/shots/business-visitor-listed.png', animations: 'disabled' });
  await guest.setViewportSize({ width: 390, height: 844 });
  await expect(buy).toBeInViewport({ ratio: 1 });
  await page.bringToFront();
  await page.getByTestId('object-card').getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Open shop', exact: true }).click();
  await expect(page.getByTestId('business')).toBeVisible();
  await guest.bringToFront();
  await buy.click();
  await expect(guest.getByTestId('purse-coins')).toHaveText((buyerBalance - price).toLocaleString('en-US'));
  await expect(guest.getByTestId('building-summary')).toHaveCount(0);
  await expect(guest.getByTestId('building-sale-buy')).toHaveCount(0);
  await refresh(page);
  await expectVisitorSummary(page, buyer);
  const after: InitResponse = await (await page.request.get('/api/init', { headers: { 'x-dev-post': post, 'x-dev-user': owner } })).json();
  expect(after.wallet!.balance).toBe(initialBalance + price);
  expect(after.island.objects.find(o => o.id === id)?.owner).toBe(`t2_${buyer}`);
  expect(after.island.claims).toEqual(initial.island.claims);
  await expect(page.getByTestId('building-sale-buy')).toHaveCount(0);
  await visitBuilding(guest, post, buyer, id);
  await expect(guest.getByRole('button', { name: 'Open shop', exact: true })).toBeVisible();
});

test('say what the place is: it opens, and its sheet shows what it earned and what its spot adds to prices', async ({ page }) => {
  await openBuilding(page, `biz-cafe-${Date.now()}`, 'builtin:cafe', `c${Date.now() % 100000000}`);
  // Before anything is said the building is just a landmark with an attraction score.
  await expect(page.getByTestId('biz-mode')).toHaveText('Landmark');
  expect(Number(await page.getByTestId('biz-attraction').innerText())).toBeGreaterThan(0);
  // There is nothing to place by hand and nothing to pay: no fittings list, no prices.
  await expect(page.locator('.bz-facilities')).toHaveCount(0);
  await expect(page.getByTestId('fac-plus-kitchen')).toHaveCount(0);

  await page.getByTestId('biz-text').fill('A cat cafe by the sea. We serve strawberry latte, cheesecake, and sell souvenirs');
  await page.getByTestId('biz-review').click();
  await expect(page.getByTestId('biz-mode')).toHaveText('Shop');
  // Nothing is arranged by the owner: no floor plan, no kitchens or tables, no list of what did not fit.
  await expect(page.getByTestId('biz-floor')).toHaveCount(0);
  await expect(page.getByTestId('biz-capacity')).toHaveCount(0);
  await expect(page.locator('.bz')).not.toContainText(/Kitchen|Table ×|Floor plan/);
  // What it shows is what the place earned today, and what its spot adds to every price.
  await expect(page.getByTestId('biz-earnings')).toContainText('Earned here today');
  await expect(page.getByTestId('earn-net')).toBeVisible();
  for (const part of ['size', 'surroundings', 'landmark']) await expect(page.getByTestId('location-' + part)).toContainText('%');
  await expect(page.getByTestId('location-bonus')).toHaveText(/^\+\d+%$/);
  await expect(page.getByTestId('offer-drink')).toBeVisible();
  await expect(page.getByTestId('offer-dessert')).toBeVisible();
  await expect(page.getByTestId('offer-goods')).toBeVisible();
  await expect(page.getByTestId('rejected-offer')).toHaveCount(0);
  await expect(page.locator('.bz .coin')).not.toHaveCount(0); // prices of what is sold, nothing else
  await page.screenshot({ path: 'e2e/shots/business-earnings.png' });

  // The price slider can be dragged with the mouse: it follows the hand and keeps where it was left.
  const handle = page.getByTestId('price-range-drink');
  await handle.scrollIntoViewIfNeeded();
  const box = await handle.boundingBox();
  if (!box) throw new Error('no slider');
  const lo = Number(await handle.getAttribute('min'));
  const hi = Number(await handle.getAttribute('max'));
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 6 });
  await page.mouse.move(box.x + box.width * 0.97, box.y + box.height / 2, { steps: 6 });
  // Still held: it has followed the pointer almost to the top, and is not locked.
  await expect(handle).toBeEnabled();
  expect(Number(await handle.inputValue())).toBeGreaterThanOrEqual(hi - 1);
  await page.mouse.move(box.x + box.width * 0.03, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  expect(Number(await handle.inputValue())).toBeLessThanOrEqual(lo + 1);
  const left = Number(await handle.inputValue());
  await expect(page.getByTestId('price-value-drink')).toHaveText(String(left));
  // Nothing has been sent yet: a button asks to confirm the new price, then reports that it is saved.
  const set = page.getByTestId('price-set-drink');
  await expect(set).toContainText(`Set price to`);
  await expect(set).toContainText(String(left));
  await set.click();
  await expect(page.getByTestId('price-saved-drink')).toHaveText('Price saved');
  expect(Number(await handle.inputValue())).toBe(left);
  // Once saved and left alone, the button goes away.
  await expect(page.getByTestId('price-saved-drink')).toHaveCount(0, { timeout: 5000 });
  await expect(page.getByTestId('price-set-drink')).toHaveCount(0);

  // The price slider is bounded by the licensed range.
  const slider = page.getByTestId('price-range-drink');
  const max = Number(await slider.getAttribute('max'));
  const min = Number(await slider.getAttribute('min'));
  expect(max).toBeGreaterThan(min);
  await slider.fill(String(max));
  await expect(page.getByTestId('price-value-drink')).toHaveText(String(max));
  await page.getByTestId('price-set-drink').click();
  await expect(page.getByTestId('price-saved-drink')).toBeVisible();

  await expect(page.getByTestId('biz-tools-toggle')).toHaveCount(0);

  // It is stored: reopening shows the same license.
  await page.getByTestId('business-close').click();
  await page.getByTestId('open-business').click();
  await expect(page.getByTestId('biz-mode')).toHaveText('Shop');
  await expect(page.getByTestId('price-value-drink')).toHaveText(String(max));
});

test('a lighthouse with nothing to sell is a landmark', async ({ page }) => {
  const duplicateKeys: string[] = [];
  page.on('console', msg => {
    if (msg.text().includes('same key')) duplicateKeys.push(msg.text());
  });
  await openBuilding(page, `biz-light-${Date.now()}`, 'builtin:lighthouse');
  await page.getByTestId('biz-text').fill('An old lighthouse. People come to look at it and the view.');
  await page.getByTestId('biz-review').click();
  await expect(page.getByTestId('biz-mode')).toHaveText('Landmark');
  await expect(page.locator('.bz-landmark')).toBeVisible();
  expect(Number(await page.getByTestId('biz-attraction').innerText())).toBeGreaterThan(20);
  await page.screenshot({ path: 'e2e/shots/19-business-landmark.png' });
  expect(duplicateKeys).toEqual([]);
});

test('one sentence opens a bakery; the menu is public and the island counts it', async ({ page }) => {
  const post = `biz-plan-${Date.now()}`;
  const user = `b${Date.now() % 100000000}`;
  await openBuilding(page, post, 'builtin:bakery', user);
  await expect(page.getByTestId('biz-floor')).toHaveCount(0);

  await page.getByTestId('biz-text').fill('A bakery. We serve coffee and cake.');
  await page.getByTestId('biz-review').click();

  // Done: the two items are on sale, and the sheet is about earnings and the spot, not about fittings.
  await expect(page.getByTestId('biz-earnings')).toBeVisible();
  await expect(page.getByTestId('location-size')).toContainText('3 × 2');
  await expect(page.getByTestId('offer-drink')).toBeVisible();
  await expect(page.getByTestId('offer-dessert')).toBeVisible();
  // Two items share the kitchen's 30 a day.
  await expect(page.getByTestId('offer-drink')).toContainText('up to 450 a day');
  // Once open, what it sells is settled: there is no box to add to the menu, only the running of the place.
  await expect(page.getByTestId('biz-review')).toHaveCount(0);
  // The scores carry an icon and a colour for how good they are, and say why when pointed at.
  await expect(page.getByTestId('score-attraction').locator('svg')).toBeVisible();
  await expect(page.getByTestId('score-attraction')).toHaveClass(/bz-score--(low|mid|high)/);
  await expect(page.getByTestId('why-quality')).toBeHidden();
  await page.getByTestId('score-quality').hover();
  await expect(page.getByTestId('why-quality')).toBeVisible();
  await expect(page.getByTestId('why-quality')).toContainText('100% set up for what it sells');
  await page.waitForTimeout(250);
  await page.screenshot({ path: 'e2e/shots/56-score-why.png' });
  await page.mouse.move(640, 700);
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'e2e/shots/47-floor-installed.png' });
  await page.getByTestId('business-close').click();

  // The operator can inspect the full menu, revenue and sale receipts from Info.
  await page.getByTestId('tool-ledger').click();
  await page.getByTestId('ledger-close').click();
  await page.getByTestId('act-info').click();
  const card = page.getByTestId('object-card');
  await expect(card.getByTestId('card-offers')).toContainText('Coffee');
  await expect(card.getByTestId('card-offers')).toContainText('Cake');
  await expect(card.getByTestId('card-offers')).toContainText('8 seats');
  await expect(card.getByTestId('card-owner')).toHaveText('You');
  await expect(card.getByTestId('card-label')).toHaveText('Bakery');
  // Nothing was paid for any of it.
  // (The shop may already have sold something, so the purse can only have grown.)
  expect(Number((await page.getByTestId('purse-coins').innerText()).replace(/[^0-9]/g, ''))).toBeGreaterThanOrEqual(5000);
  await expect(page.getByTestId('money-pop')).toHaveCount(0);
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'e2e/shots/48-card-offers.png' });
  await expect(card.locator('.card__description')).toContainText('arched shopfront');
  // Settle real resident purchases and inspect their receipts through the building card.
  expect((await page.request.get('/dev/advance?hours=6')).ok()).toBeTruthy();
  await page.evaluate(() => (window as unknown as { __game: { getState(): { pollEconomy(): Promise<void> } } }).__game.getState().pollEconomy());
  await card.getByText('Recent shop sales', { exact: true }).click();
  await expect(card.locator('.shop-receipts li').first()).toContainText(/Coffee|Cake/);
  await card.screenshot({ path: 'e2e/shots/shop-sale-history.png' });

  // The island's numbers are on screen once nothing is selected.
  await card.locator('.card__close').click();
  await expect(card).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('island-stats')).toBeVisible();
  await expect(page.getByTestId('stats-businesses')).toContainText('1');
  expect(Number((await page.getByTestId('stats-residents').innerText()).replace(/[^0-9]/g, ''))).toBeGreaterThanOrEqual(6);
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'e2e/shots/49-island-stats.png' });
});
