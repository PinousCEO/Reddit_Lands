import type { AssetDef } from '../assets/catalog';

/**
 * What a decoration, plant or small landmark does for the shops around it.
 *
 * Every such object has a use: a bench is somewhere to sit, a sign points
 * people to a shop, a lamp makes the street welcoming after dark. Residents
 * stop at these things, and the shops near them get the custom. Which use a
 * player-made piece has is proposed by the generator when it is made (from a
 * fixed list); what that use is worth is decided here, by distance and with
 * diminishing returns, so ten benches are not ten times one bench.
 */

export const AMENITY_KINDS = ['seating', 'advert', 'light', 'greenery', 'water', 'art', 'play', 'none'] as const;
export type AmenityKind = (typeof AMENITY_KINDS)[number];

export type AmenityRule = {
  /** Points of extra pull (out of 100) for a shop right next to it. */
  points: number;
  /** Tiles within which shops feel it. */
  radius: number;
  /** A sign only works for the shop nearest to it. */
  nearestOnly?: boolean;
  /** How much idle residents like to stop here (0 = they do not). */
  linger: number;
};

export const AMENITIES: Record<AmenityKind, AmenityRule> = {
  seating: { points: 4, radius: 3, linger: 0.6 },
  advert: { points: 7, radius: 5, nearestOnly: true, linger: 0.15 },
  light: { points: 2, radius: 3, linger: 0 },
  greenery: { points: 1.5, radius: 3, linger: 0 },
  water: { points: 4, radius: 4, linger: 0.5 },
  art: { points: 4, radius: 4, linger: 0.4 },
  play: { points: 5, radius: 4, linger: 0.6 },
  none: { points: 0, radius: 0, linger: 0 },
};

/** All amenities together never add more than this to one shop. */
export const MAX_AMENITY_POINTS = 15;

const BUILTIN: Record<string, AmenityKind> = {
  'builtin:bench': 'seating',
  'builtin:table_set': 'seating',
  'builtin:lamp': 'light',
  'builtin:signpost': 'advert',
  'builtin:fountain': 'water',
  'builtin:well': 'water',
  'builtin:tree_round': 'greenery',
  'builtin:tree_blossom': 'greenery',
  'builtin:tree_pine': 'greenery',
  'builtin:bush': 'greenery',
  'builtin:boat': 'art',
  'builtin:photo_frame': 'art',
};

export const cleanAmenity = (v: unknown): AmenityKind | undefined => ((AMENITY_KINDS as readonly unknown[]).includes(v) ? (v as AmenityKind) : undefined);

/** The use of an object. Buildings have none: they are the shops. */
export const amenityOf = (def: AssetDef): AmenityKind => {
  if (def.category === 'building' || def.coastalUse || def.hidden) return 'none';
  const known = BUILTIN[def.id];
  if (known) return known;
  if (def.amenity) return def.amenity;
  // A player-made piece nobody classified: plants are greenery, statues and the like are something to look at.
  if (def.creatorId) return def.category === 'nature' ? 'greenery' : def.category === 'landmark' ? 'art' : 'none';
  return 'none';
};

/** Keyword guess used by the mock generator (the real generator names the use itself). */
export const guessAmenity = (text: string, category: 'nature' | 'decor' | 'landmark'): AmenityKind => {
  const t = text.toLowerCase();
  const has = (...w: string[]): boolean => w.some((x) => t.includes(x));
  if (has('sign', 'billboard', 'banner', 'poster', 'advert', 'promo', 'board', 'flag', '간판', '광고', '홍보', '현수막', '입간판', '표지', '포스터', '배너', '전단', '안내판', '팻말', 'placard', 'flyer', 'noticeboard')) return 'advert';
  if (has('bench', 'chair', 'seat', 'sofa', 'stool', 'table', 'hammock', 'picnic', 'pavilion', 'gazebo', '벤치', '의자', '소파', '테이블', '정자', '쉼터')) return 'seating';
  if (has('lamp', 'lantern', 'light', 'torch', 'candle', '가로등', '등불', '조명', '랜턴')) return 'light';
  if (has('fountain', 'pond', 'well', 'waterfall', 'pool', '분수', '연못', '우물', '폭포')) return 'water';
  if (has('slide', 'swing', 'seesaw', 'playground', 'sandbox', 'carousel', 'ferris', 'ride', '미끄럼틀', '그네', '놀이', '회전목마', '관람차')) return 'play';
  if (category === 'nature' || has('tree', 'flower', 'bush', 'garden', 'hedge', 'planter', '나무', '꽃', '화단', '정원')) return 'greenery';
  if (has('statue', 'sculpture', 'monument', 'obelisk', 'arch', 'totem', 'mural', '동상', '조각', '기념비', '탑')) return 'art';
  return category === 'landmark' ? 'art' : 'none';
};

export type AmenitySpot = { id: string; name: string; kind: AmenityKind; x: number; z: number };
export type AmenityEffect = { points: number; from: { name: string; kind: AmenityKind; points: number }[] };
type ShopCenter = { id: string; x: number; z: number };

/** Raw attraction before stacking, shared with the map that shows which shops a piece serves. */
export const amenityPull = (spot: Pick<AmenitySpot, 'kind' | 'x' | 'z'>, shop: ShopCenter, shops: readonly ShopCenter[]): number => {
  const rule = AMENITIES[spot.kind];
  const distance = Math.hypot(spot.x - shop.x, spot.z - shop.z);
  if (rule.points <= 0 || distance > rule.radius) return 0;
  if (rule.nearestOnly) {
    let nearest = shop.id;
    let best = distance;
    for (const other of shops) {
      const d = Math.hypot(spot.x - other.x, spot.z - other.z);
      if (d < best - 1e-9 || (Math.abs(d - best) < 1e-9 && other.id < nearest)) {
        best = d;
        nearest = other.id;
      }
    }
    if (nearest !== shop.id) return 0;
  }
  return rule.points * (1 - 0.5 * distance / rule.radius);
};

/**
 * What the amenities around a shop add to its pull. `shops` are the centers of
 * all shops (needed for signs, which serve only the shop nearest to them).
 */
export const amenityEffect = (shop: ShopCenter, spots: readonly AmenitySpot[], shops: readonly ShopCenter[]): AmenityEffect => {
  const raw: { name: string; kind: AmenityKind; points: number }[] = [];
  for (const s of spots) {
    const points = amenityPull(s, shop, shops);
    if (points > 0) raw.push({ name: s.name, kind: s.kind, points });
  }
  // Diminishing returns within a kind: the second bench adds half, the third a third...
  raw.sort((a, b) => b.points - a.points);
  const seen: Partial<Record<AmenityKind, number>> = {};
  let total = 0;
  const from: AmenityEffect['from'] = [];
  for (const r of raw) {
    const n = (seen[r.kind] = (seen[r.kind] ?? 0) + 1);
    const points = r.points / n;
    total += points;
    if (n === 1) from.push({ name: r.name, kind: r.kind, points: Math.round(points * 10) / 10 });
  }
  const points = Math.round(Math.min(MAX_AMENITY_POINTS, total) * 10) / 10;
  return { points, from: from.sort((a, b) => b.points - a.points).slice(0, 3) };
};
