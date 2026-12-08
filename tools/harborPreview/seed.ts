import type { AssetDef } from '../../src/shared/assets/catalog';
import { makeCustomAsset } from '../../src/shared/assets/custom';
import { designGold } from '../../src/shared/economy/benchmarks';
import type { FishingRecord } from '../../src/shared/world/fishing';
import { createSandboxGold } from '../../src/server/adapters/providers';
import type { KeyValueStore } from '../../src/server/ports/kv';
import { recordDailyVisit } from '../../src/server/services/dailyService';
import { settleIsland } from '../../src/server/services/ecoService';
import { islandKey, ISLAND_COUNT_KEY } from '../../src/server/services/islandService';
import { buyListing, issueDesign, listAsset } from '../../src/server/services/marketService';
import { writeBook } from '../../src/server/services/parcelSocialService';
import { harborDesigns } from './designs';
import { harborSculptures } from './sculptures';
import { buildHarbor, harborGuest, harborPlayers, HARBOR_POST } from './town';

/** Run only against a private, newly created standalone store, before accepting any HTTP requests. */
export async function seedHarbor(kv: KeyValueStore, now: number) {
  const players = harborPlayers();
  const payment = createSandboxGold(kv);
  const start = now - 24 * 60_000;
  const models = [
    ...harborDesigns.map(d => ({ ...d, category: 'building' as const, housing: d.home })),
    ...harborSculptures.map(d => ({ ...d, category: 'landmark' as const, housing: false })),
  ];
  const assets: AssetDef[] = [];
  const offers = new Map<string, { id: string; price: number }>();
  for (const [i, model] of models.entries()) {
    const artist = players[i];
    const asset = makeCustomAsset('gen:' + model.slug, model.category, model.geometry, {
      name: model.name, prompt: model.prompt, footprint: model.footprint, creatorId: artist.id, creatorName: artist.name,
      ...(model.housing && { community: 'housing' as const }),
    }, undefined, true);
    const issued = await issueDesign(kv, payment, artist.id, {
      category: model.category, prompt: model.prompt, lot: model.footprint, price: designGold(model.prompt, model.footprint), daily: false,
    }, asset, start);
    if (!issued.ok) throw new Error(issued.message);
    const listed = await listAsset(kv, artist, { assetId: asset.id, price: 240 + (i * 71) % 670 }, start);
    if (!listed.ok) throw new Error(listed.message);
    assets.push(asset);
    offers.set(asset.id, listed.listing);
  }
  const island = buildHarbor(assets.slice(0, harborDesigns.length), assets.slice(harborDesigns.length), players, start);
  await kv.set(islandKey(HARBOR_POST), JSON.stringify(island));
  await kv.incrBy(ISLAND_COUNT_KEY, 1);

  // Exchange actual licenses: simulated builders own the design standing on their plots;
  // the other community members are collectors. Each purchase goes through the normal wallet and sales ledger.
  const holdings = new Set(assets.map(a => a.creatorId + '/' + a.id));
  let trades = 0;
  async function acquire(buyer: string, assetId: string) {
    const key = buyer + '/' + assetId;
    if (holdings.has(key)) return;
    const offer = offers.get(assetId)!;
    const result = await buyListing(kv, buyer, offer.id, start + trades * 1800, offer.price);
    if (!result.ok) throw new Error(result.message);
    holdings.add(key);
    trades++;
  }
  for (const object of island.objects) {
    if (object.owner && offers.has(object.assetId)) await acquire(object.owner, object.assetId);
  }
  for (const [i, player] of players.entries()) {
    await acquire(player.id, assets[(i * 5 + 1) % assets.length].id);
  }

  const captions = [
    'Built the exchange so the two clocks face the plaza. Come around the south entrance to see the bridge.',
    'The whale fountain makes a perfect meeting point. I took the long way home past the greenhouse.',
    'Found this place from the little lane behind the bathhouse. Just picked up the design for my own lot.',
    'My favorite view is the roofline from the other side of the square.',
  ];
  const square = island.claims!.find(c => c.owner === players[0].id)!;
  for (const [i, text] of captions.entries()) {
    await writeBook(kv, HARBOR_POST, i ? players[60 + i] : players[0], 'land', i ? 'sign' : 'intro',
      { claimId: square.id, text, requestId: 'harbor-note-' + i }, start + (18 + i) * 60_000);
  }
  // A regular already holds the harbor's fishing record, so the aquarium on the fishing court shows a catch, and
  // tapping it lights up the champion's places. The record holder is a shopkeeper here (the one with the most
  // buildings), so their shops show the champion's pull. Same key and record shape the fishing API writes when a
  // catch beats the island record (src/server/routes/fishing.ts).
  const held = new Map<string, number>();
  for (const o of island.objects) if (o.owner && o.owner !== harborGuest.id && !/tree|bush|flower|bench|lamp|sign/i.test(o.assetId)) held.set(o.owner, (held.get(o.owner) ?? 0) + 1);
  const angler = [...players].sort((x, y) => (held.get(y.id) ?? 0) - (held.get(x.id) ?? 0))[0] ?? players[0];
  const champion: FishingRecord = { name: angler.name, species: 'Sea bass', cm: 68, user: angler.id };
  await kv.set('angling:champion:' + HARBOR_POST, JSON.stringify(champion));
  // Start the player's return visit directly on the island, with their own active storefront and building lot.
  await recordDailyVisit(kv, harborGuest.id, now);
  await settleIsland(kv, island, start);
  const economy = await settleIsland(kv, island, now);
  console.log('[harbor preview] %d simulated players, %d original designs, %d license purchases, %d plots, %d residents',
    players.length, assets.length, trades, island.claims!.length, economy.population);
}
