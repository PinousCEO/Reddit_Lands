import { DISTRICT_RULES } from './districtRules';
import { isWearableOrnament } from '../assets/ornament';
import { ENVIRONMENT_RULES } from './environmentRules';
import { RETAIL_PROFILES } from './retail';
import { FACILITIES, MAX_FACILITY_UNITS, SEAT_TURNS, SITTINGS, STAYS_PER_ROOM, TAKEAWAY_PER_KITCHEN } from './facilityRules';

/** An immutable edition of the island's tariff. The server installs this edition
 * in Redis before issuing designs or licenses. All amounts are game currency. */
export const BENCHMARKS = {
  version: 5,
  // What a design costs depends on the ground it is made for, not on what it turns out to be:
  // the player only describes it, and what it is (shop, home, landmark, scenery) is judged afterwards.
  creationGold: { upTo: [[2, 5], [4, 10], [11, 25]] as [number, number][], unsized: 25 },
  largeBuilding: { minTiles: 12, gold: 50 },
  // Residents a home, school or other community building brings, per tile of ground (in housing weight; see districtRules).
  community: { housing: 0.35, school: 0.4, health: 0.3, civic: 0.25 },
  land: { baseCoinsPerTile: 200, freeTiles: 25, maxClaimSide: 12, maxOwned: 256 },
  district: DISTRICT_RULES,
  environment: ENVIRONMENT_RULES,
  retail: RETAIL_PROFILES,
  facilities: FACILITIES,
  dailyService: { seatTurns: SEAT_TURNS, sittings: SITTINGS, staysPerRoom: STAYS_PER_ROOM, takeawayPerKitchen: TAKEAWAY_PER_KITCHEN, maxFacilityUnits: MAX_FACILITY_UNITS },
  vending: { gold: 5, buildCoins: 400, dailyUnits: 180 },
  construction: { base: 200, tile: 180, floor: 100, window: 20, detail: 30 },
  // Base price before the licensed markup for service quality.
  unitCoins: {
    beverage: 4, drink: 12, meal: 12, dessert: 9, grocery: 9, goods: 10.2,
    lodging: 15.2, exhibition: 13, aquarium: 13, show: 14, play: 12,
    animal_experience: 15, sightseeing: 11,
  },
  tierScale: { everyday: 1, nice: 2.5, premium: 6, luxury: 14 },
  licensing: { minimumShare: 0.6, qualityMarkup: 0.9, defaultTicketShare: 0.6, unitCostShare: { product: 0.45, service: 0.3, admission: 0.3 } },
  // Recognized items have a fixed scale even if the interpreter changes its
  // mind about their tier. Other items use one of the four catalog tiers.
  items: [
    { names: ['cola', 'coke', 'soda', '콜라', '사이다'], scale: 1 },
    { names: ['coffee', 'latte', 'tea', '커피', '라떼', '차'], scale: 1 },
    { names: ['gum', '껌'], scale: 0.75 },
    { names: ['mushroom', 'mushrooms', '버섯'], scale: 1.4 },
    { names: ['candle', '양초'], scale: 2 },
    { names: ['bouquet', '꽃다발'], scale: 3.1 },
    { names: ['puppy', '강아지'], scale: 6 },
    { names: ['computer', 'computers', 'laptop', '컴퓨터', '노트북'], scale: 14 },
  ],
};

export type Benchmarks = typeof BENCHMARKS;

/** Exclude venues that merely contain a vending machine. Match nouns rather
 * than "machine" generally (a coffee machine in a cafe is equipment). */
export const isStandaloneVending = (prompt: string): boolean => {
  // A location qualifier describes where the cabinet stands, not its footprint.
  const subject = prompt.split(/\s+(?:next to|by|beside|near|outside|in front of|inside)\s+/iu)[0]
    .replace(/^.*(?:옆에?|앞에?|안에?|근처에?)\s+(?=[^\s]+\s*자판기|자판기)/u, '');
  if (!/\bvending[ -]machine\b|자(?:동\s*판매|판)기/iu.test(subject)) return false;
  const host = /\b(caf[eé]|restaurant|museum|arcade|store|shop|hall|park|station|library|hotel|school|hospital|market|theat(?:er|re)|mall|gym|office|building)\b|카페|식당|박물관|매장|공원|가게|상점|도서관|호텔|병원|학교|건물/iu;
  const secondary = /\b(?:with|featuring|containing|equipped with)\b.+vending[ -]machine|자판기(?:가|를|도)?\s*(?:있는|갖춘|설치한)/iu;
  return !host.test(subject) && !secondary.test(subject);
};

/** Gold for one design: by the size of the lot it is made for. The same for a shop, a school, a statue or a tree. */
export const basicDesignLot = (footprint: readonly number[]): boolean => footprint.length === 2 && footprint.every(n => n >= 1 && n <= 3);

/** A player's tile dimensions can also be written in the brief, for example "4×3 카페". */
export function writtenDesignFootprint(prompt: string): [number, number] | undefined {
  const text = prompt.normalize('NFKC');
  const sizes = /(1[0-2]|[1-9])\s*(?:칸\s*)?(?:[x×*]|\bby\b)\s*(1[0-2]|[1-9])/giu;
  for (const match of text.matchAll(sizes)) {
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    // Exclude product codes, physical units, decimals and three-dimensional measurements.
    if (/[\da-z._-]$|\d\s*(?:[x×*]|by)\s*$/iu.test(before) ||
        /^\d|^\.\d|^\s*(?:[x×*]|by)\s*\d|^\s*(?:mm|cm|ft|inches|meters|metres|m)\b/iu.test(after)) continue;
    if (/^\s*(?:windows?\b|doors?\b|panes?\b|창문|유리창|픽셀)/iu.test(after) ||
        /(?:windows?|doors?|panes?|창문|유리창)\s*$/iu.test(before)) continue;
    const tileSize = /^\s*(?:[- ]?tiles?\b|footprint\b|lot\b|칸|타일|부지)/iu.test(after) ||
      /(?:footprint|lot size|부지|대지|타일)\s*[:=]?\s*$/iu.test(before);
    if (!tileSize && (/\b(?:with|featuring|next to|beside|near)\b/iu.test(before) ||
        (match[1] === '4' && match[2] === '4' && /\b(?:truck|jeep|suv|off[- ]?road|drive)\b|트럭|지프|차량/iu.test(text)))) continue;
    return [Number(match[1]), Number(match[2])];
  }
  return undefined;
}

/** A written tile size and a marked rectangle both limit how much ground the design can use. */
export const pricedDesignFootprint = (prompt: string, marked?: [number, number], site?: [number, number]): [number, number] | undefined => {
  if (isStandaloneVending(prompt) || isWearableOrnament(prompt)) return [1, 1];
  const written = writtenDesignFootprint(prompt);
  const bounds = [marked, site, written].filter((value): value is [number, number] => !!value);
  return bounds.length ? [Math.min(...bounds.map(([w]) => w)), Math.min(...bounds.map(([, d]) => d))] : undefined;
};

export const designGold = (prompt: string, footprint?: readonly number[], catalog = BENCHMARKS): number => {
  if (isStandaloneVending(prompt)) return catalog.vending.gold;
  if (!footprint) return catalog.creationGold.unsized;
  const tiles = footprint[0] * footprint[1];
  if (tiles >= catalog.largeBuilding.minTiles) return catalog.largeBuilding.gold;
  return catalog.creationGold.upTo.find(([most]) => tiles <= most)?.[1] ?? catalog.creationGold.unsized;
};
