import type { BuildingTradeResponse } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { rectOf } from '../../shared/world/editor';
import { businessOwnerId, overlaps } from '../../shared/world/land';
import type { KeyValueStore } from '../ports/kv';
import { businessRecordKey, parseBusinessRecord } from './businessService';
import { settleIsland } from './ecoService';
import { getOrCreateIsland } from './islandService';
import { islandLock, withLock } from './lock';
import { loadAssets } from './marketService';
import { commitPropertyTrade, PropertyTradeError, type PropertyPlayer } from './propertyTrade';

type BuildingAction = 'list' | 'unlist' | 'purchase';
const stale = () => new PropertyTradeError('conflict', 'This building offer changed. Refresh it before buying.');

export const buildingAction = (kv: KeyValueStore, postId: string, player: PropertyPlayer, action: BuildingAction,
  input: Record<string, unknown>, clock: () => number): Promise<BuildingTradeResponse> =>
  withLock(kv, islandLock(postId), async () => {
    const now = clock();
    const island = await getOrCreateIsland(kv, postId, now);
    const object = island.objects.find(o => o.id === input.objectId);
    if (!object) throw new PropertyTradeError('not_found', 'Building not found.');
    if (island.rental?.objectId === object.id) throw new PropertyTradeError('forbidden','This shop is offered for rent.');
    await loadAssets(kv, [object.assetId]);
    const asset = getBuiltinAsset(object.assetId);
    if (asset?.category !== 'building' && asset?.category !== 'landmark')
      throw new PropertyTradeError('bad_request', 'Only a building or landmark can be listed here.');
    const businessKey = businessRecordKey(postId, object.id);
    const raw = asset.community ? undefined : await kv.get(businessKey);
    const operator = parseBusinessRecord(raw, object.id)?.operatorId;
    const owner = businessOwnerId(object, operator, island.claims ?? []);
    const updated = { ...object };
    let claims = island.claims;
    let paid = 0;
    let seller: string | undefined;
    const expected: Record<string, string | undefined> = {};
    const writes: Record<string, string> = {};
    const revision = island.revision + 1;
    if (action === 'purchase') {
      const sale = object.sale;
      if (!sale || !owner || sale.sellerId !== owner || sale.price !== input.price || sale.listedRevision !== input.listedRevision) throw stale();
      if (owner === player.id) throw new PropertyTradeError('forbidden', 'You already own this building.');
      // Settle revenue and stock through this instant for the old operator, then transfer the resulting shop.
      await settleIsland(kv, island, now);
      if (!asset.community) {
        const settled = await kv.get(businessKey);
        expected[businessKey] = settled;
        if (settled) {
          const record = parseBusinessRecord(settled, object.id);
          if (!record) throw stale();
          writes[businessKey] = JSON.stringify({ ...record, operatorId: player.id, operatorName: player.name });
        }
      }
      seller = owner;
      paid = sale.price;
      updated.owner = player.id;
      updated.ownerName = player.name;
      delete updated.sale;
      // A listed deed that included this building no longer describes what its seller owns.
      const footprint = rectOf(object, asset);
      claims = claims?.map(claim => {
        if (claim.askingPrice === undefined || !overlaps(claim, footprint)) return claim;
        const withdrawn = { ...claim };
        delete withdrawn.askingPrice;
        return withdrawn;
      });
    } else {
      if (owner !== player.id) throw new PropertyTradeError('forbidden', 'Only its owner can list this building.');
      if (action === 'list') {
        if (typeof input.price !== 'number' || !Number.isSafeInteger(input.price) || input.price < 1)
          throw new PropertyTradeError('bad_request', 'Enter a positive whole asking price.');
        updated.sale = { sellerId: player.id, price: input.price, listedRevision: revision };
        if (object.owner === player.id) updated.ownerName = player.name;
      } else {
        delete updated.sale;
      }
    }
    const next = { ...island, revision, objects: island.objects.map(o => o.id === object.id ? updated : o), ...(claims ? { claims } : {}) };
    if (next.coastalTrade && seller) next.coastChangedAt = now;
    return commitPropertyTrade(kv, island, next, expected, writes, player.id, paid, seller);
  });
