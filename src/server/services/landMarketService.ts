import type { BuyLandResponse, IslandDTO, LandValueMap, LandMarketResponse, LandQuoteTile, LandQuoteResponse } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { appraiseLand, appraiseLandTiles } from '../../shared/economy/district';
import { EDIT_MARGIN, rectOf, type Rect } from '../../shared/world/editor';
import { freeTilesLeft, overlaps, ownerAt, tilesOwnedBy, type Claim } from '../../shared/world/land';
import type { KeyValueStore } from '../ports/kv';
import { districtPlaces, settleIsland } from './ecoService';
import { getOrCreateIsland, planLandPurchase } from './islandService';
import { islandLock, withLock } from './lock';
import { loadAssets } from './marketService';
import { loadBenchmarks } from './benchmarkService';
import { commitPropertyTrade, PropertyTradeError as LandError, type PropertyPlayer } from './propertyTrade';

type Action = 'quote' | 'buy' | 'list' | 'unlist' | 'purchase';
const stale = () => new LandError('conflict', 'The plot or its price changed. Refresh it before buying.');

/** Only complete, seller-owned improvements can be included in a deed. Wild vegetation stays in place. */
const improvements = (island: IslandDTO, claim: Claim) => {
  const objects: IslandDTO['objects'] = [];
  for (const object of island.objects) {
    const def = getBuiltinAsset(object.assetId);
    if (!def) return { objects, restriction: 'A design on this island could not be loaded.' };
    if (!object.owner && def.category === 'nature') continue;
    const rect = rectOf(object, def);
    if (!overlaps(claim, rect)) continue;
    if (object.owner !== claim.owner) return { objects, restriction: 'An improvement belongs to someone else.' };
    if (rect.x0 < claim.x0 || rect.y0 < claim.y0 || rect.x0 + rect.w > claim.x0 + claim.w || rect.y0 + rect.d > claim.y0 + claim.d)
      return { objects, restriction: 'An improvement crosses the plot boundary.' };
    objects.push(object);
  }
  return { objects, restriction: undefined };
};

export const landMarket = async (kv: KeyValueStore, island: IslandDTO, viewer: string | null, now: number): Promise<LandMarketResponse> => {
  const [places, catalog] = await Promise.all([districtPlaces(kv, island, now), loadBenchmarks(kv)]);
  return {
    revision: island.revision,
    parcels: (island.claims ?? []).map(claim => {
      const { objects, restriction } = improvements(island, claim);
      return { claim, appraisal: appraiseLand(claim, places, catalog.land.baseCoinsPerTile), includedObjects: objects.length,
        canList: viewer === claim.owner && !restriction, ...(restriction ? { restriction } : {}) };
    }),
  };
};

/** The map uses the same settled traffic and per-tile assessor as the purchase quote. */
export const landValueMap = async (kv: KeyValueStore, postId: string, player: PropertyPlayer, clock: () => number): Promise<LandValueMap> =>
  withLock(kv, islandLock(postId), async () => {
    const at = clock();
    const island = await getOrCreateIsland(kv, postId, at);
    const [places, catalog] = await Promise.all([districtPlaces(kv, island, at), loadBenchmarks(kv)]);
    const { w, h } = island.grid;
    const base = catalog.land.baseCoinsPerTile;
    const values = appraiseLandTiles({ x0: 0, y0: 0, w, d: h }, places, base);
    const mask = (r: Rect) => {
      for (let y = Math.max(0, r.y0); y < Math.min(h, r.y0 + r.d); y++)
        values.fill(0, y * w + Math.max(0, r.x0), y * w + Math.min(w, r.x0 + r.w));
    };
    mask({ x0: 0, y0: 0, w, d: EDIT_MARGIN });
    mask({ x0: 0, y0: h - EDIT_MARGIN, w, d: EDIT_MARGIN });
    mask({ x0: 0, y0: 0, w: EDIT_MARGIN, d: h });
    mask({ x0: w - EDIT_MARGIN, y0: 0, w: EDIT_MARGIN, d: h });
    for (const claim of island.claims ?? []) mask(claim);
    for (const object of island.objects) {
      const def = getBuiltinAsset(object.assetId);
      if (def && def.category !== 'nature' && object.owner !== player.id) mask(rectOf(object, def));
    }
    return { revision: island.revision, width: w, base, values };
  });

/** The island lock also serializes building edits and settlements. Wallet locks span every island. */
export const landAction = async (kv: KeyValueStore, postId: string, player: PropertyPlayer, action: Action, input: Record<string, unknown>,
  clock: () => number): Promise<BuyLandResponse | LandQuoteResponse> => {
  const run = async () => {
    const [island, catalog] = await Promise.all([getOrCreateIsland(kv, postId, clock()), loadBenchmarks(kv)]);
    // Buying open land is judged against the island as it stands (is the ground free, what does it cost now):
    // another player's purchase or build elsewhere must not block it. Trades of an existing plot still name the state they saw.
    if (action !== 'quote' && action !== 'buy' && input.revision !== island.revision) throw stale();
    await loadAssets(kv, island.objects.map(o => o.assetId));
    const expected: Record<string, string | undefined> = {};
    const writes: Record<string, string> = {};
    let next: IslandDTO;
    let price = 0;
    let seller: string | undefined;
    if (action === 'quote' || action === 'buy') {
      const plan = planLandPurchase(island, input, player);
      if (!plan.ok) throw new LandError(plan.code, plan.message);
      next = plan.next;
      const rect = plan.rect;
      const claims = island.claims ?? [];
      const places = await districtPlaces(kv, island, clock());
      const values = appraiseLandTiles(rect, places, catalog.land.baseCoinsPerTile);
      const tiles: LandQuoteTile[] = values.map((value, index) => {
        const x = rect.x0 + index % rect.w;
        const y = rect.y0 + Math.floor(index / rect.w);
        return { value, status: ownerAt(claims, x, y)?.owner === player.id ? 'owned' : 'paid' };
      });
      // Cover the most valuable new tiles first, independent of drag direction.
      const grant = freeTilesLeft(claims, player.id);
      const uncovered = tiles.filter(tile => tile.status === 'paid').sort((a, b) => b.value - a.value);
      for (const tile of uncovered.slice(0, grant)) tile.status = 'free';
      price = uncovered.slice(grant).reduce((sum, tile) => sum + tile.value, 0);
      if (action === 'quote') return { price, appraisal: values.reduce((sum, value) => sum + value, 0), tiles, revision: island.revision };
      // Old clients displayed the flat base price and can only confirm a transaction for that amount.
      if ((input.expectedPrice === undefined ? plan.price : input.expectedPrice) !== price) throw stale();
    } else {
      const claims = island.claims ?? [];
      const claim = claims.find(c => c.id === input.claimId);
      if (!claim) throw new LandError('not_found', 'Plot not found.');
      if (action !== 'purchase' && claim.owner !== player.id) throw new LandError('forbidden', 'Only the plot owner may change its listing.');
      const updated = { ...claim };
      let objects = island.objects;
      if (action === 'unlist') {
        delete updated.askingPrice;
      } else {
        const included = improvements(island, claim);
        if (included.restriction) throw new LandError('forbidden', included.restriction);
        if (action === 'list') {
          if (typeof input.price !== 'number' || !Number.isSafeInteger(input.price) || input.price < 1)
            throw new LandError('bad_request', 'Enter a positive whole asking price.');
          updated.askingPrice = input.price;
        } else {
          if (player.id === claim.owner) throw new LandError('forbidden', 'You already own this plot.');
          if (claim.askingPrice === undefined || claim.askingPrice !== input.price) throw stale();
          if (tilesOwnedBy(claims, player.id) + claim.w * claim.d > catalog.land.maxOwned)
            throw new LandError('forbidden', 'This purchase would exceed your island land limit.');
          price = claim.askingPrice;
          seller = claim.owner;
          updated.firstOwner = claim.firstOwner ?? seller;
          updated.owner = player.id;
          updated.ownerName = player.name;
          delete updated.askingPrice;
          // Pay the seller through the last completed slice; the next slice belongs to the buyer.
          await settleIsland(kv, island, clock());
          const ids = new Set(included.objects.map(o => o.id));
          objects = objects.map(o => {
            if (!ids.has(o.id)) return o;
            const transferred = { ...o, owner: player.id, ownerName: player.name };
            delete transferred.sale;
            return transferred;
          });
          for (const o of included.objects) {
            const def = getBuiltinAsset(o.assetId)!;
            if (def.category !== 'building' && def.category !== 'landmark') continue;
            const key = `biz:${postId}:${o.id}`;
            const raw = await kv.get(key);
            expected[key] = raw;
            if (!raw) continue;
            const record = JSON.parse(raw);
            if (record.operatorId !== seller) throw new LandError('forbidden', 'A business has another operator.');
            writes[key] = JSON.stringify({ ...record, operatorId: player.id, operatorName: player.name });
          }
        }
      }
      next = { ...island, objects, claims: claims.map(c => c.id === claim.id ? updated : c), revision: island.revision + 1 };
    }
    if (next.coastalTrade && seller) next.coastChangedAt = clock();
    return commitPropertyTrade(kv, island, next, expected, writes, player.id, price, seller);
  };
  return withLock(kv, islandLock(postId), run);
};
