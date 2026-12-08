import type { PlaceDTO } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { AMENITIES, amenityOf, amenityPull } from '../../shared/economy/amenity';
import { DISTRICT_RULES } from '../../shared/economy/districtRules';
import type { PlacedObject } from '../../shared/world/islandGenerator';
import { t } from '../i18n';
import { coastalHomeDraw } from '../../shared/economy/coast';
import { communityWeight } from '../../shared/assets/purpose';
import type { EncodedGrid } from '../../shared/world/terrain';

/** A neighbourhood's pull on a shop is shown once it is big enough to matter. */
export const SHOWN_BOOST = 5;

export const reachOf = (object: PlacedObject, place: PlaceDTO | undefined): number => {
  const def = getBuiltinAsset(object.assetId);
  if (!def || def.hidden) return 0;
  const kind = amenityOf(def);
  if (kind !== 'none') return AMENITIES[kind].radius;
  return def.category === 'landmark' && !place?.community ? DISTRICT_RULES.radius : 0;
};

type Spot = { id: string; name: string; x: number; z: number; distance: number };

/**
 * What a selected thing does to its surroundings, or receives from them, always as ground: a radius painted on
 * the island and a pin on everything involved. A bench shows the shops it helps, a home the shops its residents
 * reach, a shop the neighbours it draws custom from. Nothing about reach is said only in a line of text.
 */
export const objectReach = (object: PlacedObject, objects: readonly PlacedObject[], places: readonly PlaceDTO[] | undefined, grid?: EncodedGrid) => {
  const def = getBuiltinAsset(object.assetId);
  if (!def || def.hidden) return null;
  const place = places?.find(p => p.objectId === object.id);
  const kind = amenityOf(def);
  if (def.coastalUse === 'sculpture' && grid) {
    const homes = objects.filter(o => {
      const asset = getBuiltinAsset(o.assetId);
      return asset && (asset.id === 'builtin:cottage' || asset.id === 'builtin:townhouse' || communityWeight(asset) > 0);
    });
    const draw = coastalHomeDraw({ grid, objects: [object] }, homes);
    const recipients: Spot[] = homes.flatMap((o,i) => draw[i] ? [{ id:o.id, name:getBuiltinAsset(o.assetId)!.name, x:o.x, z:o.z, distance:Math.hypot(o.x-object.x,o.z-object.z) }] : []);
    return { role: 'village' as const, radius: 0, kind, recipients, nearest: undefined,
      title: t('coast.village'), summary: t('coast.homes',{n:recipients.length}) };
  }
  const shopsById = new Map(places?.filter(p => p.offers.length > 0).map(p => [p.objectId, p]));
  const shops: Spot[] = objects.flatMap(o => {
    const shop = shopsById.get(o.id);
    return shop ? [{ id: o.id, name: shop.label ?? shop.name, x: o.x, z: o.z, distance: Math.hypot(o.x - object.x, o.z - object.z) }] : [];
  });
  const others = shops.filter(shop => shop.id !== object.id).sort((a, b) => a.distance - b.distance);
  const nearest = others[0];
  const amenity = reachOf(object, place);
  if (amenity) {
    const spot = { x: object.x, z: object.z, kind };
    const recipients = others.filter(shop => amenityPull(spot, shop, shops) > 0);
    // District reach for a landmark also depends on the walkable routes between businesses.
    // Only an amenity has exact beneficiaries available from distance alone.
    const summary = kind === 'none' ? t('reach.district')
      : !places ? ''
      : !recipients.length ? t('reach.none')
      : recipients.length === 1 ? t(kind === 'advert' ? 'reach.advert' : 'reach.one', { name: recipients[0].name })
      : t('reach.shops', { n: recipients.length, names: recipients.slice(0, 3).map(shop => shop.name).join(', ') });
    return { role: 'gives' as const, radius: amenity, kind, recipients, nearest, title: t('reach.title', { n: amenity }), summary };
  }
  if (place?.community) {
    // The people it brings live here. Shops within an easy walk get them at full strength; farther ones get fewer.
    const radius = DISTRICT_RULES.effortlessWalk;
    const recipients = others.filter(shop => shop.distance <= radius);
    const summary = recipients.length ? t('reach.homeShops', { n: place.residents, shops: recipients.length }) : t('reach.homeNone', { n: place.residents });
    return { role: 'home' as const, radius, kind, recipients, nearest, title: t('reach.home', { n: radius }), summary };
  }
  if (place && place.offers.length > 0 && place.boost >= SHOWN_BOOST && place.boostFrom.length > 0) {
    // What the books say adds to this shop's custom, found on the ground: the nearest thing of each name in its district.
    const radius = DISTRICT_RULES.radius;
    const recipients: Spot[] = [];
    for (const name of new Set(place.boostFrom)) {
      const source = objects
        .filter(o => o.id !== object.id && (getBuiltinAsset(o.assetId)?.name === name || shopsById.get(o.id)?.name === name))
        .map(o => ({ id: o.id, name, x: o.x, z: o.z, distance: Math.hypot(o.x - object.x, o.z - object.z) }))
        .filter(o => o.distance <= radius)
        .sort((a, b) => a.distance - b.distance)[0];
      if (source) recipients.push(source);
    }
    return { role: 'receives' as const, radius, kind, recipients, nearest, title: t('reach.shop', { n: radius }), summary: t('reach.shopFrom', { n: place.boost, names: [...new Set(place.boostFrom)].join(', ') }) };
  }
  return null;
};

export type ObjectReach = NonNullable<ReturnType<typeof objectReach>>;
