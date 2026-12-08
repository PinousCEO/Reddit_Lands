import { BENCHMARKS } from '../economy/benchmarks';
import { DISTRICT_RULES } from '../economy/districtRules';
import type { AssetDef } from './catalog';
import { ornamentSubject } from './ornament';
import { coastalPurpose, coastalSubject, type CoastalUse } from './coastalPurpose';

/**
 * What a player-made thing is. The player only describes it; the generator's
 * model proposes one of these (from a fixed list), and the rules here decide
 * what that is worth. A shop earns, a home or school brings residents, a
 * landmark draws visitors, scenery makes the street around it busier.
 */

export type DesignCategory = 'building' | 'nature' | 'decor' | 'landmark';
export const COMMUNITY_KINDS = ['housing', 'school', 'health', 'civic'] as const;
export type CommunityKind = (typeof COMMUNITY_KINDS)[number];
export type Purpose = { category: DesignCategory; community?: CommunityKind; coastalUse?: CoastalUse };

const CATEGORIES: readonly DesignCategory[] = ['building', 'nature', 'decor', 'landmark'];
/** Accepts a model's proposal only if it is one of the known kinds. */
export const cleanPurpose = (raw: unknown): Purpose | undefined => {
  if (!raw || typeof raw !== 'object') return undefined;
  const v = raw as { category?: unknown; community?: unknown; coastalUse?: unknown };
  if (!(CATEGORIES as readonly unknown[]).includes(v.category)) return undefined;
  const category = v.category as DesignCategory;
  if (v.coastalUse === 'fishery' || v.coastalUse === 'lodging' || v.coastalUse === 'sculpture')
    return coastalPurpose(v.coastalUse);
  const community = (COMMUNITY_KINDS as readonly unknown[]).includes(v.community) ? (v.community as CommunityKind) : undefined;
  return category === 'building' && community ? { category, community } : { category };
};

const has = (text: string, pattern: RegExp): boolean => pattern.test(text);

/** Identify the venue itself. A museum sign, a neighbouring café and a gallery wall are separate designs. */
export const describesMuseum = (prompt: string): boolean => {
  const subject = prompt.normalize('NFC').split(/\s+(?:with|featuring|containing|housing|near|next to|beside|outside|inside|for|at|of|from|in|advertising|promoting|depicting|inspired by)\s+/iu)[0]
    .replace(/[^,.!?]*?(?:옆|근처|맞은편|앞|뒤|내부|안)(?:쪽)?(?:에(?:서)?|의)\s*/gu, '');
  const noun = /\b(?:museums?|art galler(?:y|ies)|exhibition halls?)\b|박물관|미술관|전시관/iu.exec(subject);
  if (!noun) return false;
  const after = subject.slice(noun.index + noun[0].length);
  return !/^\s*(?:[- ]themed\s+|['’]s\s+)?(?:(?:gift|souvenir)\s+shop|café|cafe|shop|store|sign(?:board|post)?|poster|banner|billboard|advert(?:isement)?|flyer|bench|gate|wall|statue|model|replica|miniature)\b/iu.test(after) &&
    !/^\s*(?:옆|근처|앞|뒤|안에|밖|내부에|맞은편|전용|용|에\s*(?:놓을|둘|있는|세울))|^(?:의|을|를|에)?\s*(?:기념품\s*(?:가게|매장|상점)|카페|홍보|광고|포스터|전단|배너|간판|안내판|입간판|현수막|벤치|정문|축소판|모형)/u.test(after);
};

export const isMuseumDesign = (asset: Pick<AssetDef, 'name' | 'prompt' | 'creatorId'>): boolean =>
  !!asset.creatorId && (describesMuseum(asset.prompt ?? '') || describesMuseum(asset.name));

/** The same café vocabulary selects the building category and its keyword-model silhouette. */
export const describesCafe = (text: string): boolean =>
  /카페|까페|커피\s*(?:숍|샵|전문점|하우스)|\b(?:caf[eé]s?|coffee[ -]?(?:shops?|houses?))(?!\p{L})/iu.test(text.normalize('NFC'));

/**
 * Keyword stand-in for the model's judgment (used by the Mock generator, and
 * when the model's answer is unusable). It knows a few dozen words.
 */
export const guessPurpose = (prompt: string, _footprint?: readonly number[]): Purpose => {
  const t = prompt.toLowerCase();
  const ornament = ornamentSubject(t);
  if (ornament) return { category: ornament === 'item' ? 'decor' : 'building' };
  const coast = coastalSubject(t);
  if (coast) return coastalPurpose(coast);
  // Something made to advertise a place is not the place: "a promo board for our shop" is a board.
  if (has(t, /\b(sign|signs|signboard|signpost|billboard|banner|poster|placard|flyer|advert|advertisement|ad|promo|promotion|noticeboard)\b|간판|입간판|현수막|홍보|광고|포스터|배너|전단|안내판|표지판|팻말/u)) {
    return { category: has(t, /\b(giant|grand|huge)\b|거대/u) ? 'landmark' : 'decor' };
  }
  // A part of a place is not the place: a school gate is a gate.
  if (has(t, /\b(gate|gateway|fence|wall|arch|archway|sign|signpost|billboard|banner|bench|lamp|lantern|cart|flag|mailbox|pot|planter|fountain|well|pond)\b|분수|우물|연못|정문|대문|교문|울타리|담장|간판|현수막|아치|벤치|가로등|우체통|깃발|화분/u)) {
    return { category: has(t, /\b(giant|grand|huge)\b|거대/u) ? 'landmark' : 'decor' };
  }
  if (describesCafe(t) || has(t, /\b(shop|store|bakery|restaurant|diner|market|stand|stall|bar|pub|inn|hotel|resort|motel|hostel|museum|gallery|aquarium|theat(?:er|re)|cinema|arcade|salon|spa|vending|blacksmith|bookstore|boutique|pharmacy)\b|가게|상점|식당|빵집|꽃집|찻집|술집|마트|시장|판매|자판기|호텔|리조트|모텔|펜션|민박|여관|박물관|미술관|수족관|극장|영화관|서점|약국|미용실/u)) return { category: 'building' };
  if (has(t, /\b(school|academy|university|college|kindergarten|library|campus)\b|학교|하이스쿨|스쿨|대학|유치원|도서관/u)) return { category: 'building', community: 'school' };
  if (has(t, /\b(hospital|clinic|infirmary)\b|병원|의원|보건소/u)) return { category: 'building', community: 'health' };
  if (has(t, /\b(town hall|city hall|police|fire station|post office|community cent(?:er|re)|church|temple|shrine|chapel)\b|시청|경찰서|소방서|우체국|주민센터|교회|성당|사원|회관/u)) return { category: 'building', community: 'civic' };
  if (has(t, /\b(house|home|apartments?|cottage|villa|mansion|dorm|dormitory|residence|cabin)\b|주택|아파트|빌라|기숙사|저택|가정집|오두막/u)) return { category: 'building', community: 'housing' };
  if (has(t, /\b(monument|tower|giant|grand|dragon|obelisk|ferris|lighthouse|windmill|carousel|statue|colossus|pyramid|skywalk|bridge)\b|동상|기념비|탑|거대|관람차|등대|풍차|회전목마/u)) return { category: 'landmark' };
  if (has(t, /\b(tree|flower|flowers|tulips?|bush|rock|boulder|crystal|plant|palm|shrub|hedge|mushroom)\b|나무|꽃|바위|덤불|화단|수풀/u)) return { category: 'nature' };
  return { category: 'decor' };
};

/** Housing weight a community building adds where it stands (see environment.ts). */
export const communityWeight = (def: Pick<AssetDef, 'community' | 'footprint'>, catalog = BENCHMARKS): number =>
  def.community ? Math.round(def.footprint[0] * def.footprint[1] * catalog.community[def.community] * 100) / 100 : 0;

/** Residents it brings on an island that already has its founding homes. */
export const communityResidents = (def: Pick<AssetDef, 'community' | 'footprint'>, catalog = BENCHMARKS): number =>
  Math.round(communityWeight(def, catalog) * DISTRICT_RULES.residentsPerNewHousingWeight);
