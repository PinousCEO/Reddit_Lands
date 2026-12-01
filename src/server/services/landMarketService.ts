import type { BuyLandResponse, IslandDTO, LandMarketResponse, LandQuoteResponse } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { appraiseLand } from '../../shared/economy/district';
import { rectOf } from '../../shared/world/editor';
import { overlaps, tilesOwnedBy, type Claim } from '../../shared/world/land';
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
      // The marked rectangle is appraised as a whole; the player pays that rate for the tiles that are new and not free.
      const rect = plan.rect;
      const appraisal = appraiseLand(rect, await districtPlaces(kv, island, clock()), catalog.land.baseCoinsPerTile);
      const paidTiles = plan.price / catalog.land.baseCoinsPerTile;
      price = Math.round(appraisal * paidTiles / (rect.w * rect.d));
      if (action === 'quote') return { price, appraisal, revision: island.revision };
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
    return commitPropertyTrade(kv, island, next, expected, writes, player.id, price, seller);
  };
  return withLock(kv, islandLock(postId), run);
};
