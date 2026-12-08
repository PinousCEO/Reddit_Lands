import { measureBlueprint, raiseBlueprint } from '../assets/blueprint';
import type { AssetDef } from '../assets/catalog';
import { measureRecipe } from '../assets/recipe';
import { isMuseumDesign } from '../assets/purpose';
import { NEEDS, type Need } from '../model/models';
import { BENCHMARKS, type Benchmarks } from '../economy/benchmarks';
import { retailPurpose, type RetailPurpose } from '../economy/retail';

/**
 * AI Business Compiler — deterministic core.
 *
 * An interpreter (an LLM, or the keyword mock) only translates the owner's
 * free text into a PROPOSAL: "these are the things they want to offer, and
 * each is roughly this kind of thing". Everything that matters economically
 * is decided here by fixed rules run through the tool registry below:
 * what is actually possible with the building's size and facilities, how many
 * guests fit, what it costs to run, and the allowed price range.
 *
 * The tools follow the MCP shape (name, description, JSON-schema input, pure
 * handler), so the same registry can be handed to an LLM for function calling
 * or exposed by an MCP server. Every call made during a compilation is
 * recorded in the report, which is public.
 */

export const RULES_VERSION = 13;

// ------------------------------------------------------------------ facilities

export * from '../economy/facilityRules';
import { FACILITIES, FACILITY_KINDS, MAX_FACILITY_UNITS, SEAT_TURNS, SITTINGS, STAYS_PER_ROOM, TAKEAWAY_PER_KITCHEN, type FacilityCounts, type FacilityKind } from '../economy/facilityRules';

// ----------------------------------------------------------------- offer kinds

/** How guests pay: per item, per stay/experience, or a ticket at the door. */
export type OfferMode = 'product' | 'service' | 'admission';

export type OfferKind =
  | 'meal'
  | 'drink'
  | 'dessert'
  | 'goods'
  | 'grocery'
  | 'beverage'
  | 'lodging'
  | 'exhibition'
  | 'aquarium'
  | 'show'
  | 'play'
  | 'animal_experience'
  | 'sightseeing';

type OfferRule = {
  mode: OfferMode;
  /** Facility -> minimum units. All must be met. */
  requires: Partial<Record<FacilityKind, number>>;
  satisfies: Partial<Record<Need, number>>;
  /** Kept for reference; the floor needed is the area of the required facilities. */
  minArea: number;
  /** Words the mock interpreter recognises. */
  words: string[];
};

export const OFFER_RULES: Record<OfferKind, OfferRule> = {
  meal: { mode: 'product', requires: { kitchen: 2, seating: 1 }, satisfies: { hunger: 0.8, social: 0.2 }, minArea: 1.5, words: ['meal', 'food', 'restaurant', 'diner', 'bistro', 'pasta', 'pizza', 'noodle', 'ramen', 'curry', 'burger', 'taco', 'burrito', 'lunch', 'dinner', 'soup', 'sandwich', 'steak', 'sushi', 'seafood', '식사', '음식', '레스토랑', '식당'] },
  drink: { mode: 'product', requires: { kitchen: 1 }, satisfies: { thirst: 0.7, rest: 0.15 }, minArea: 0.8, words: ['coffee', 'latte', 'tea', 'drink', 'juice', 'lemonade', 'smoothie', 'cafe', 'café', 'milk', 'cocoa', '커피', '라떼', '음료', '카페'] },
  dessert: { mode: 'product', requires: { kitchen: 1 }, satisfies: { hunger: 0.45, luxury: 0.3 }, minArea: 0.8, words: ['cake', 'dessert', 'cookie', 'bread', 'bakery', 'pastry', 'croissant', 'muffin', 'waffle', 'ice cream', 'donut', 'pie', 'candy', '케이크', '디저트', '빵'] },
  goods: { mode: 'product', requires: { counter: 1 }, satisfies: { luxury: 0.5, art: 0.2, fun: 0.15 }, minArea: 0.4, words: ['souvenir', 'gift', 'shop', 'goods', 'merchandise', '상품', 'flower', 'flowers', 'toy', 'book', 'clothes', 'shoe', 'craft', 'postcard', 'candle', 'flower shop', 'store', '기념품', '상점', '선물', 'bookstore', 'florist', 'library shop', 'toyshop', 'electronics', 'computer', 'laptop', 'smartphone', 'phone', 'tablet', 'camera', 'appliance', 'television', 'tv', '서점', '책', '장난감', '꽃집', '꽃다발', '노트북', '컴퓨터', '전자제품', '휴대폰', '옷가게', '신발가게'] },
  // Food and drink sold off the shelf to take home: it feeds people, it is not a keepsake.
  grocery: { mode: 'product', requires: { counter: 1 }, satisfies: { hunger: 0.65, thirst: 0.2 }, minArea: 0.4, words: ['grocery', 'groceries', 'potato', 'potatoes', 'vegetable', 'vegetables', 'fruit', 'apple', 'apples', 'mushroom', 'mushrooms', 'snack', 'snacks', 'egg', 'eggs', 'cheese', 'honey', 'market', '감자', '채소', '야채', '과일', '버섯', '과자', '매점', '식료품'] },
  // Drinks in a bottle or a can, off a shelf or out of a machine: they quench thirst like a cafe's, without a kitchen.
  beverage: { mode: 'product', requires: { counter: 1 }, satisfies: { thirst: 0.6, fun: 0.1 }, minArea: 0.4, words: ['cola', 'coke', 'soda', 'vending', 'bottled', 'canned', 'lemonade stand', 'water bottle', '콜라', '사이다', '자판기', '음료수', '탄산'] },
  lodging: { mode: 'service', requires: { guest_room: 1 }, satisfies: { rest: 0.9 }, minArea: 1.0, words: ['hotel', 'resort', 'motel', 'inn', 'lodge', 'room', 'suite', 'stay', 'lodging', 'sleep', 'bed', 'hostel', 'guesthouse', '숙박', '호텔', '리조트', '모텔', '펜션', '여관', '민박', '객실'] },
  exhibition: { mode: 'admission', requires: { exhibit: 2 }, satisfies: { culture: 0.6, knowledge: 0.4, art: 0.2 }, minArea: 1.4, words: ['museum', 'gallery', 'exhibit', 'exhibition', 'art', 'history', 'painting', '박물관', '미술관', '전시'] },
  aquarium: { mode: 'admission', requires: { tank: 2 }, satisfies: { fun: 0.5, knowledge: 0.4, nature: 0.3 }, minArea: 1.6, words: ['aquarium', 'fish', 'tank', 'sea life', 'underwater', '아쿠아리움', '수족관', '수조'] },
  show: { mode: 'admission', requires: { stage: 1, seating: 2 }, satisfies: { fun: 0.6, culture: 0.4, social: 0.2 }, minArea: 2.0, words: ['show', 'concert', 'theater', 'theatre', 'performance', 'music', 'play', 'cinema', '공연', '극장', '콘서트'] },
  play: { mode: 'admission', requires: { playground: 1 }, satisfies: { fun: 0.8, adventure: 0.3 }, minArea: 1.0, words: ['playground', 'ride', 'arcade', 'amusement', 'game', 'carousel', 'roller coaster', '놀이', '놀이공원'] },
  // Paying to walk on, climb or look out from the sight itself. No product is needed: the place is the offer.
  sightseeing: { mode: 'admission', requires: { deck: 1 }, satisfies: { fun: 0.4, nature: 0.35, adventure: 0.3 }, minArea: 0.8, words: ['skywalk', 'observation', 'observatory', 'lookout', 'viewpoint', 'sightseeing', 'admission', 'ticket', 'tickets', 'entrance', 'tour', 'bridge', 'ferris', '스카이워크', '전망대', '전망', '출렁다리', '관광', '입장료', '입장', '관람'] },
  animal_experience: { mode: 'service', requires: { seating: 1, playground: 1 }, satisfies: { fun: 0.5, nature: 0.4, social: 0.2 }, minArea: 1.4, words: ['cat', 'dog', 'animal', 'pet', 'petting', 'bunny', 'rabbit', '고양이', '강아지', '동물'] },
};
export const OFFER_KINDS = Object.keys(OFFER_RULES) as OfferKind[];

/** Made in the kitchen: these share its menu slots and its daily output. */
const KITCHEN_KINDS: readonly OfferKind[] = ['meal', 'drink', 'dessert'];
const usesKitchen = (k: OfferKind): boolean => KITCHEN_KINDS.includes(k);
/** Sold off the display shelves: these share the shelves' slots and daily output. */
const onShelf = (k: OfferKind): boolean => k === 'goods' || k === 'grocery' || k === 'beverage';
/** What spare floor is best used for, per kind of offer. */
const GROWS_WITH: Record<OfferKind, FacilityKind> = {
  meal: 'seating',
  drink: 'seating',
  dessert: 'seating',
  goods: 'counter',
  grocery: 'counter',
  beverage: 'counter',
  lodging: 'guest_room',
  exhibition: 'exhibit',
  aquarium: 'tank',
  show: 'seating',
  play: 'playground',
  animal_experience: 'seating',
  sightseeing: 'deck',
};

// ----------------------------------------------------------------- data shapes

/** Everything the rules may look at. Built by the server from stored state. */
export type BusinessSnapshot = {
  asset: AssetDef;
  benchmarks?: Benchmarks;
  facilities: FacilityCounts;
  /** Is the building next to a road tile? */
  roadAccess: boolean;
  /** Catalog value of decorations and nature within a few tiles. */
  surroundingsValue: number;
  /** Other places already drawing visitors nearby (landmarks, businesses). */
  nearbyAttractions: number;
  /** The nearest landmark, if one stands within LOCATION.landmarkReach tiles: its name and how far it is. */
  nearestLandmark?: { name: string; distance: number };
  /** How far the building has been renovated: 1 (as built) to UPGRADES.maxLevel. */
  level?: number;
  /** People working here besides the owner: 0 to STAFF.max. */
  staff?: number;
};

/**
 * Growing a business that already runs. Adding a floor is paid once, in Coins:
 * the building goes up a storey, which is more floor for tables, shelves and a
 * longer menu (it serves more, it does not by itself draw more). Staff are paid every day
 * and let it serve more people, better. Both are plain numbers the rules
 * read; neither can be bought with anything but Coins earned in the game.
 */
export const UPGRADES = { maxLevel: 3, quality: 0, attraction: 0, costShare: [0, 0, 0.6, 1.2], minBase: 1000 } as const;
/**
 * How many storeys a building may have. It grows upward on the land it has,
 * and how far depends on how much ground it stands on: a hut cannot carry a
 * tower. Open-air sites and things that are not buildings stay as they are.
 */
export const maxFloorsFor = (asset: AssetDef): number => {
  if (asset.category !== 'building' || !asset.blueprint || asset.blueprint.site) return 1;
  const area = asset.footprint[0] * asset.footprint[1];
  return area < 4 ? 1 : area < 12 ? 2 : UPGRADES.maxLevel;
};
/** The asset as it stands with that many storeys: taller walls, more floor, the same footprint. */
export const withFloors = (asset: AssetDef, floors: number): AssetDef => {
  const n = Math.min(maxFloorsFor(asset), Math.max(1, Math.floor(floors)));
  return n > 1 && asset.blueprint ? { ...asset, blueprint: raiseBlueprint(asset.blueprint, n) } : asset;
};
export const STAFF = { max: 3, wage: 150, quality: 0.04, capacity: 0.3 } as const;
/**
 * Buying ahead. An owner may buy a batch of an item from the mainland at a
 * discount; sales then come out of that stock and cost nothing more. When the
 * stock is gone the shop does not close: it goes back to buying as it sells,
 * at the normal cost. So stocking up is a reason to look in every day, never
 * a punishment for being away.
 */
export const STOCK = { batch: 150, discountPercent: 35, maxBatches: 4 } as const;
/** Units in one batch of this offer: fewer for bigger things. */
export const batchUnits = (scale: number): number => Math.max(3, Math.round(STOCK.batch / Math.max(0.5, scale)));
export const batchCost = (unitCost: number, scale: number): number => Math.round((batchUnits(scale) * unitCost * (100 - STOCK.discountPercent)) / 100);

export const levelOf = (s: { level?: number }): number => Math.min(UPGRADES.maxLevel, Math.max(1, Math.floor(s.level ?? 1)));
export const staffOf = (s: { staff?: number }): number => Math.min(STAFF.max, Math.max(0, Math.floor(s.staff ?? 0)));
/** Coins to renovate this building to `level` (2 or 3). */
export const upgradeCost = (asset: AssetDef, level: number): number => Math.round(Math.max(UPGRADES.minBase, asset.cost) * (UPGRADES.costShare[level] ?? 0));

/** What the interpreter hands back. Treated as untrusted. */
/**
 * How big a purchase an item is. The interpreter says which class a thing
 * belongs to (a cola, a pair of shoes, a puppy, a computer); what that means
 * in Coins is fixed here. A bigger ticket is bought by fewer people and takes
 * more room on the shelf, so a day's takings stay in the same range whatever
 * a shop deals in: a tier changes the kind of business, not how much it earns.
 */
export const PRICE_TIERS = BENCHMARKS.tierScale;
export type PriceTier = keyof typeof PRICE_TIERS;
export const PRICE_TIER_NAMES = Object.keys(PRICE_TIERS) as PriceTier[];
const tierOf = (v: unknown): PriceTier => ((PRICE_TIER_NAMES as readonly unknown[]).includes(v) ? (v as PriceTier) : 'everyday');

/** The class a scale falls in (for the tag shown to the player). */
export const tierOfScale = (scale: number): PriceTier => (scale < 1.7 ? 'everyday' : scale < 4 ? 'nice' : scale < 9.5 ? 'premium' : 'luxury');
const cleanScale = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(20, Math.max(0.5, v)) : 1);

export type ProposedOffer = { name: string; kind: string; tier?: string; purpose?: string };
export type Proposal = { label: string; offers: ProposedOffer[] };
export type Interpreter = { name: string; isMock: boolean; interpret: (description: string, snapshot: BusinessSnapshot) => Promise<unknown> | unknown };

export type ApprovedOffer = {
  id: string;
  name: string;
  kind: OfferKind;
  mode: OfferMode;
  satisfies: Partial<Record<Need, number>>;
  purpose?: RetailPurpose;
  /** Allowed price in Coins, both ends inclusive. */
  priceRange: [number, number];
  /** Price currently charged (owner may move it inside the range). */
  price: number;
  /** Cost to the owner per sale. */
  unitCost: number;
  /** Most sales possible per day. */
  dailyLimit: number;
  /** How big a purchase it is: sets the price level, how many people buy, and how many fit in stock. */
  tier: PriceTier;
  /** How big a purchase this is next to a cola (1). Prices, cost, stock and how many buy all follow it. */
  scale?: number;
};

export type RejectedOffer = { name: string; reason: string; needs: string[] };

/** 'shop' sells things, 'venue' charges at the door, 'landmark' is free and simply draws visitors. */
export type BusinessMode = 'shop' | 'venue' | 'landmark';

export type ToolCall = { tool: string; args: unknown; result: unknown };

/** One line of the floor plan: what stands inside and what it gives. */
export type FloorRow = { kind: FacilityKind; name: string; units: number; area: number; seats: number; output: number; slots: number };
export type FloorPlan = {
  /** Ground the building stands on, in tiles. */
  lot: [number, number];
  /** Interior floor measured from the building itself, in tiles. */
  interior: number;
  used: number;
  free: number;
  rows: FloorRow[];
};
/** A fitting arrangement worked out from the floor and what the operator wants to offer. */
export type SuggestedPlan = {
  facilities: FacilityCounts;
  area: number;
  /** Units still to put in. They take floor, never Coins. */
  adds: { kind: FacilityKind; name: string; units: number }[];
  /** Proposed offers that cannot fit even with the best arrangement. */
  dropped: string[];
};

export type ValidationReport = {
  rulesVersion: number;
  interpreter: string;
  label: string;
  mode: BusinessMode;
  status: 'approved' | 'conditional' | 'rejected' | 'landmark';
  approved: ApprovedOffer[];
  rejected: RejectedOffer[];
  capacity: number;
  dailyUpkeep: number;
  /** Renovation level (1..3) and staff (0..3) the numbers below already include. */
  level?: number;
  staff?: number;
  quality: number;
  /** 0..100: how strongly this place pulls visitors by itself. */
  attraction: number;
  usableArea: number;
  usedArea: number;
  floor: FloorPlan;
  /** What standing here adds to every price, in percent: by the size of the place, its surroundings and the nearest landmark. */
  location?: { size: number; surroundings: number; landmark: number; bonus: number };
  /** Why each headline number is what it is, in plain sentences (shown as tooltips). */
  reasons: { attraction: string[]; quality: string[]; capacity: string[]; upkeep: string[]; price?: string[] };
  /** Null when nothing is proposed or everything needed is already installed. */
  suggested: SuggestedPlan | null;
  toolCalls: ToolCall[];
};

// -------------------------------------------------------------- pure measures

const round1 = (n: number): number => Math.round(n * 10) / 10;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/**
 * Interior floor in tiles. Measured from the building itself (the ground floor
 * of every volume, times its storeys), so a small hut on a big lot does not get
 * a department store's floor. Simple kiosks without a modelled interior count
 * half their lot. Statues, fountains and the like have none.
 */
export const usableAreaOf = (asset: AssetDef): number => {
  const lot = asset.footprint[0] * asset.footprint[1];
  if (asset.category !== 'building' && asset.category !== 'landmark') return 0;
  const area = asset.blueprint ? measureBlueprint(asset.blueprint).floorArea :
    asset.category === 'building' ? lot * 0.5 : asset.creatorId ? lot * 0.6 : 0;
  // A pocket museum can display a single exhibit in its entrance, even on a one-tile lot.
  return round1(isMuseumDesign(asset) ? Math.max(area, FACILITIES.exhibit.area) : area);
};

export const usedAreaOf = (f: FacilityCounts): number => round1(FACILITY_KINDS.reduce((sum, k) => sum + (f[k] ?? 0) * FACILITIES[k].area, 0));

/** 0..1: how much of the interior floor is fitted out. */
export const floorUse = (asset: AssetDef, f: FacilityCounts): number => {
  const interior = usableAreaOf(asset);
  return interior > 0 ? Math.min(1, usedAreaOf(f) / interior) : 0;
};

/** Normalises facility counts: known kinds, whole non-negative units, capped. */
export const cleanFacilities = (raw: unknown): FacilityCounts => {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: FacilityCounts = {};
  for (const k of FACILITY_KINDS) {
    const v = src[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 1) out[k] = Math.min(MAX_FACILITY_UNITS, Math.floor(v));
  }
  return out;
};

// ------------------------------------------------------------------ the tools

export type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (snapshot: BusinessSnapshot, args: Record<string, unknown>) => unknown;
};

const noArgs = { type: 'object', properties: {} };
const kindArg = { type: 'object', properties: { kind: { type: 'string', enum: OFFER_KINDS } }, required: ['kind'] };

const capacity = (s: BusinessSnapshot): number => FACILITY_KINDS.reduce((sum, k) => sum + (s.facilities[k] ?? 0) * FACILITIES[k].seats, 0);
const facilityOutput = (s: BusinessSnapshot, kind: FacilityKind): number =>
  (s.facilities[kind] ?? 0) * (kind === 'counter' && s.asset.vending ? (s.benchmarks ?? BENCHMARKS).vending.dailyUnits : FACILITIES[kind].output);
const production = (s: BusinessSnapshot): number => FACILITY_KINDS.reduce((sum, k) => sum + facilityOutput(s, k), 0);
const units = (s: BusinessSnapshot, k: FacilityKind): number => s.facilities[k] ?? 0;

/** How many different things fit on the menu (kitchen) and on display (shelves). */
const menuSlots = (s: BusinessSnapshot): { menu: number; display: number } => ({
  menu: units(s, 'kitchen') * FACILITIES.kitchen.slots,
  display: units(s, 'counter') * FACILITIES.counter.slots,
});

const floorPlan = (s: BusinessSnapshot): FloorPlan => {
  const interior = usableAreaOf(s.asset);
  const rows: FloorRow[] = FACILITY_KINDS.filter((k) => units(s, k) > 0).map((k) => {
    const d = FACILITIES[k];
    const n = units(s, k);
    return { kind: k, name: d.name, units: n, area: round1(n * d.area), seats: n * d.seats, output: facilityOutput(s, k), slots: n * d.slots };
  });
  const used = usedAreaOf(s.facilities);
  return { lot: [s.asset.footprint[0], s.asset.footprint[1]], interior, used, free: round1(Math.max(0, interior - used)), rows };
};

const requiredFacilities = (s: BusinessSnapshot, kind: OfferKind): FacilityCounts =>
  kind === 'exhibition' && isMuseumDesign(s.asset) && usableAreaOf(s.asset) < 2 * FACILITIES.exhibit.area
    ? { exhibit: 1 } : OFFER_RULES[kind].requires;

/**
 * Works out an arrangement for the wanted offers, in the order they were asked
 * for: an offer is taken if what it needs (its facilities, and a menu or shelf
 * slot) still fits on the floor next to everything taken before it; otherwise
 * it is left out and the next one is tried. A place that cooks keeps room for
 * guests: two tables are reserved before the menu may grow (one, or none, on a
 * floor too small for that). Spare floor then goes to whatever lets the place
 * serve more guests. Never removes what is installed.
 */
export const planFloor = (s: BusinessSnapshot, wanted: readonly { name: string; kind: OfferKind }[]): SuggestedPlan => {
  const interior = usableAreaOf(s.asset);
  const areaOf = (f: FacilityCounts): number => FACILITY_KINDS.reduce((sum, k) => sum + (f[k] ?? 0) * FACILITIES[k].area, 0);
  const need = (list: readonly { kind: OfferKind }[], tables: number): FacilityCounts => {
    const f: FacilityCounts = { ...s.facilities };
    const raise = (k: FacilityKind, n: number): void => {
      if (n > 0) f[k] = Math.max(f[k] ?? 0, n);
    };
    for (const o of list) for (const [fk, min] of Object.entries(requiredFacilities(s, o.kind)) as [FacilityKind, number][]) raise(fk, min);
    const kitchenItems = list.filter((o) => usesKitchen(o.kind)).length;
    const goodsItems = list.filter((o) => onShelf(o.kind)).length;
    if (kitchenItems > 0) {
      raise('kitchen', Math.ceil(kitchenItems / FACILITIES.kitchen.slots));
      raise('seating', tables);
    }
    if (goodsItems > 0) raise('counter', Math.ceil(goodsItems / FACILITIES.counter.slots));
    return f;
  };
  const pick = (tables: number): { kept: { name: string; kind: OfferKind }[]; dropped: string[] } => {
    const kept: { name: string; kind: OfferKind }[] = [];
    const dropped: string[] = [];
    for (const o of wanted) {
      if (areaOf(need([...kept, o], tables)) <= interior + 1e-6) kept.push(o);
      else dropped.push(o.name);
    }
    return { kept, dropped };
  };
  // Prefer the arrangement that keeps guest tables; fall back when the floor is too small for any offer that way.
  let tables = 2;
  let choice = pick(tables);
  while (choice.kept.length === 0 && tables > 0) choice = pick(--tables);
  const { kept, dropped } = choice;
  const facilities = need(kept, kept.length > 0 ? tables : 0);
  // Spare floor: more of what the first offer lives on (tables for a cafe, shelves for a shop...).
  if (kept.length > 0) {
    const grow = GROWS_WITH[kept[0].kind];
    while ((facilities[grow] ?? 0) < MAX_FACILITY_UNITS && areaOf(facilities) + FACILITIES[grow].area <= interior + 1e-6) facilities[grow] = (facilities[grow] ?? 0) + 1;
  }
  const adds = FACILITY_KINDS.map((k) => ({ kind: k, name: FACILITIES[k].name, units: (facilities[k] ?? 0) - (s.facilities[k] ?? 0) })).filter((x) => x.units > 0);
  return { facilities, area: round1(areaOf(facilities)), adds, dropped };
};

/** Daily running costs are a few percent of what a working shop takes in: felt, but a quiet day is survivable. */
export const UPKEEP_SCALE = 5;

const upkeep = (s: BusinessSnapshot): number =>
  Math.round(UPKEEP_SCALE * (2 + 0.6 * s.asset.footprint[0] * s.asset.footprint[1] + FACILITY_KINDS.reduce((sum, k) => sum + (s.facilities[k] ?? 0) * FACILITIES[k].upkeep, 0))) + staffOf(s) * STAFF.wage;

/** 0..1. Rises with how fully the floor is fitted out, access and surroundings. Never with money or who paid for the model. */
const quality = (s: BusinessSnapshot): number => {
  const invest = floorUse(s.asset, s.facilities);
  const charm = Math.tanh(s.surroundingsValue / 2200);
  return Math.round(clamp(0.25 + 0.45 * invest + (s.roadAccess ? 0.15 : 0) + 0.15 * charm + UPGRADES.quality * (levelOf(s) - 1) + STAFF.quality * staffOf(s), 0, 1) * 100) / 100;
};

const attraction = (s: BusinessSnapshot): number => {
  const fp = s.asset.footprint[0] * s.asset.footprint[1];
  const height = s.asset.blueprint ? measureBlueprint(s.asset.blueprint).maxHeight : s.asset.recipe ? measureRecipe(s.asset.recipe).height : 1;
  const glow = s.asset.recipe ? measureRecipe(s.asset.recipe).glowCount : 0;
  const landmark = s.asset.category === 'landmark' ? 1.6 : 1;
  const scale = Math.tanh((fp * 0.5 + height * 0.9 + glow * 0.4) / 6);
  const investment = Math.tanh(s.asset.cost / 7000);
  const charm = Math.tanh(s.surroundingsValue / 2600);
  // Crowding: the more attractions already stand nearby, the less each new one adds.
  const crowd = 1 / (1 + 0.35 * s.nearbyAttractions);
  const raw = (0.5 * scale + 0.3 * investment + 0.2 * charm) * landmark * (s.roadAccess ? 1 : 0.6) * crowd;
  return Math.round(clamp(raw + (UPGRADES.attraction * (levelOf(s) - 1)) / 100, 0, 1) * 100);
};

/** The same facts the scores are computed from, said in words. Deterministic. */
const explain = (s: BusinessSnapshot): ValidationReport['reasons'] => {
  const [w, d] = s.asset.footprint;
  const height = s.asset.blueprint ? measureBlueprint(s.asset.blueprint).maxHeight : s.asset.recipe ? measureRecipe(s.asset.recipe).height : 1;
  const attractionWhy = [
    `Size: ${w} × ${d} tiles, ${round1(height)} tall. Bigger and taller draws more.`,
    `Build value: ${s.asset.cost}. Costlier builds draw more.`,
    s.surroundingsValue > 0 ? `Trees and decoration within 4 tiles are worth ${s.surroundingsValue}. More raises it.` : 'Nothing pretty within 4 tiles. Trees, lamps and benches nearby raise it.',
    s.roadAccess ? 'It stands by a road, so visitors reach it easily.' : 'No road touches it: 40% is lost. Paint a road next to it.',
  ];
  if (s.asset.category === 'landmark') attractionWhy.push('It is a landmark: 60% extra.');
  if (levelOf(s) > 1) attractionWhy.push(`${levelOf(s)} storeys: a taller building is seen from further away.`);
  if (s.nearbyAttractions > 0) attractionWhy.push(`${s.nearbyAttractions} other landmark${s.nearbyAttractions > 1 ? 's' : ''} within 6 tiles share the attention.`);
  const use = Math.round(floorUse(s.asset, s.facilities) * 100);
  const qualityWhy = [
    usableAreaOf(s.asset) > 0 ? `The place is ${use}% set up for what it sells. That is done for you when it opens.` : 'There is no room inside to serve anyone.',
    s.roadAccess ? 'By a road: +15.' : 'Not by a road: no +15.',
    s.surroundingsValue > 0 ? `Pleasant surroundings (worth ${s.surroundingsValue}) add up to +15.` : 'Bare surroundings: nothing added. Plant or decorate nearby.',
  ];
  if (staffOf(s) > 0) qualityWhy.push(`${staffOf(s)} staff: +${Math.round(STAFF.quality * staffOf(s) * 100)}, and ${Math.round(STAFF.capacity * staffOf(s) * 100)}% more can be served a day.`);
  const seatRows = FACILITY_KINDS.filter((k) => (s.facilities[k] ?? 0) > 0 && FACILITIES[k].seats > 0);
  const capacityWhy = seatRows.length > 0 ? seatRows.map((k) => `${FACILITIES[k].name} × ${s.facilities[k]}: ${(s.facilities[k] ?? 0) * FACILITIES[k].seats} guests.`) : ['Nothing here holds guests yet. Say what this place is and it is fitted out.'];
  const running = FACILITY_KINDS.reduce((sum, k) => sum + (s.facilities[k] ?? 0) * FACILITIES[k].upkeep * UPKEEP_SCALE, 0);
  const upkeepWhy = [`A ${w} × ${d} lot costs ${Math.round(UPKEEP_SCALE * (2 + 0.6 * w * d))} a day to keep.`, ...(running > 0 ? [`Running what it sells: ${running} a day.`] : []), ...(staffOf(s) > 0 ? [`${staffOf(s)} staff: ${staffOf(s) * STAFF.wage} a day in wages.`] : []), 'It is taken from the day\'s sales.'];
  const at = locationPercent(s);
  const priceWhy = [
    `Size: a ${w} × ${d} place adds ${at.size}% (up to ${Math.round(100 * LOCATION.size)}% for a large one).`,
    s.surroundingsValue > 0 ? `Surroundings: trees and decoration within 4 tiles add ${at.surroundings}% (up to ${Math.round(100 * LOCATION.surroundings)}%).` : `Surroundings: nothing pretty within 4 tiles, so nothing is added (up to ${Math.round(100 * LOCATION.surroundings)}%).`,
    s.nearestLandmark ? `Landmark: ${s.nearestLandmark.name} is ${Math.round(s.nearestLandmark.distance)} tiles away and adds ${at.landmark}% (up to ${Math.round(100 * LOCATION.landmark)}% right beside one).` : `Landmark: none within ${LOCATION.landmarkReach} tiles, so nothing is added (up to ${Math.round(100 * LOCATION.landmark)}%).`,
  ];
  return { attraction: attractionWhy, quality: qualityWhy, capacity: capacityWhy, upkeep: upkeepWhy, price: priceWhy };
};

const checkOffer = (s: BusinessSnapshot, kind: OfferKind): { ok: boolean; needs: string[] } => {
  const needs: string[] = [];
  let floorNeeded = 0;
  for (const [fk, min] of Object.entries(requiredFacilities(s, kind)) as [FacilityKind, number][]) {
    const have = s.facilities[fk] ?? 0;
    floorNeeded += min * FACILITIES[fk].area;
    if (have < min) needs.push(`${FACILITIES[fk].name} x${min - have}`);
  }
  const area = usableAreaOf(s.asset);
  if (area + 1e-6 < floorNeeded) needs.push(`${round1(floorNeeded)} tiles of floor (this building has ${area})`);
  return { ok: needs.length === 0, needs };
};

/**
 * What a place can charge is decided by where and how large it is, not by anything the owner fits inside:
 * a big place, pleasant surroundings and a landmark close by each add up to a fifth to every price.
 * The goods cost the owner the same wherever they are sold, so the whole premium is profit.
 */
export const LOCATION = { plain: 0.82, size: 0.2, surroundings: 0.2, landmark: 0.2, fullLot: 24, fullSurroundings: 2200, landmarkNear: 2, landmarkReach: 12 } as const;

/** Each part as a share (0..1) of its full premium, and the premium they add up to. */
export const locationOf = (s: BusinessSnapshot): { size: number; surroundings: number; landmark: number; bonus: number } => {
  const size = Math.tanh((s.asset.footprint[0] * s.asset.footprint[1]) / LOCATION.fullLot);
  const surroundings = Math.tanh(s.surroundingsValue / LOCATION.fullSurroundings);
  const landmark = s.nearestLandmark
    ? clamp(1 - Math.max(0, s.nearestLandmark.distance - LOCATION.landmarkNear) / (LOCATION.landmarkReach - LOCATION.landmarkNear), 0, 1)
    : 0;
  return { size, surroundings, landmark, bonus: LOCATION.size * size + LOCATION.surroundings * surroundings + LOCATION.landmark * landmark };
};

/** The premium in whole percent, as a license records it. */
export const locationPercent = (s: BusinessSnapshot): NonNullable<ValidationReport['location']> => {
  const at = locationOf(s);
  return { size: Math.round(100 * LOCATION.size * at.size), surroundings: Math.round(100 * LOCATION.surroundings * at.surroundings),
    landmark: Math.round(100 * LOCATION.landmark * at.landmark), bonus: Math.round(100 * at.bonus) };
};

/** What one sale costs the owner, as a share of the item's base price. The lowest allowed price (0.6) still covers it. */
const priceRange = (s: BusinessSnapshot, kind: OfferKind, size = 1): { min: number; max: number; unitCost: number; suggested: number } => {
  const rule = OFFER_RULES[kind];
  // Tickets at the door are not graded by tier: a sight is a sight.
  const scale = rule.mode === 'admission' ? 1 : size;
  const { unitCoins, licensing } = s.benchmarks ?? BENCHMARKS;
  const plain = unitCoins[kind] * scale;
  const base = plain * (LOCATION.plain + locationOf(s).bonus);
  const q = quality(s);
  // Entry may be free: the owner decides. Everything else has a floor price.
  const min = rule.mode === 'admission' ? 0 : Math.max(1, Math.round(base * licensing.minimumShare));
  const max = Math.max(min + 1, Math.round(base * (1 + licensing.qualityMarkup * q)));
  const unitCost = Math.max(0, Math.round(plain * licensing.unitCostShare[rule.mode]));
  return { min, max, unitCost, suggested: rule.mode === 'admission' ? Math.max(1, Math.round(max * licensing.defaultTicketShare)) : Math.round((min + max) / 2) };
};

/**
 * Most sales a day for ONE item of this kind when `sharing` items draw on the
 * same facility. Kitchen food is bounded by what the kitchen makes and by who
 * can be served: seats turn over a few times a day; drinks and desserts can
 * also go over the counter, meals cannot. Goods are bounded by the shelves.
 */
/** Staff let a place serve more people in a day. */
const dailyLimit = (s: BusinessSnapshot, kind: OfferKind, sharing = 1, size = 1): number => Math.floor(baseLimit(s, kind, sharing, size) * (1 + STAFF.capacity * staffOf(s)));

const baseLimit = (s: BusinessSnapshot, kind: OfferKind, sharing: number, size: number): number => {
  // Bigger things take more shelf, more kitchen time, more of a room: fewer can be sold in a day.
  const share = Math.max(1, Math.floor(sharing)) * (OFFER_RULES[kind].mode === 'admission' ? 1 : size);
  if (usesKitchen(kind)) {
    const made = units(s, 'kitchen') * FACILITIES.kitchen.output;
    const seated = capacity(s) * SEAT_TURNS;
    const served = kind === 'meal' ? seated : seated + units(s, 'kitchen') * TAKEAWAY_PER_KITCHEN;
    return Math.floor(Math.min(made, served) / share);
  }
  if (onShelf(kind)) return Math.floor(facilityOutput(s, 'counter') / share);
  if (kind === 'lodging') return Math.floor((units(s, 'guest_room') * FACILITIES.guest_room.seats * STAYS_PER_ROOM) / share);
  // Tickets and experiences: how many fit, eighteen sittings a day.
  return capacity(s) * SITTINGS;
};

/** MCP-style tool registry. Handlers are pure functions of the snapshot. */
export const TOOLS: Tool[] = [
  { name: 'inspect_building', description: 'Measured size of the building: footprint, interior floor area, height, doors and windows.', inputSchema: noArgs, run: (s) => ({ footprint: s.asset.footprint, usableArea: usableAreaOf(s.asset), hasInterior: usableAreaOf(s.asset) > 0, ...(s.asset.blueprint ? measureBlueprint(s.asset.blueprint) : s.asset.recipe ? measureRecipe(s.asset.recipe) : {}) }) },
  { name: 'inspect_asset_metadata', description: 'Catalog facts about the asset: category, build cost, whether it is player-made.', inputSchema: noArgs, run: (s) => ({ id: s.asset.id, name: s.asset.name, category: s.asset.category, buildCost: s.asset.cost, playerMade: !!s.asset.creatorId }) },
  { name: 'inspect_facilities', description: 'Installed facilities and the floor area they occupy.', inputSchema: noArgs, run: (s) => ({ facilities: s.facilities, usedArea: usedAreaOf(s.facilities), usableArea: usableAreaOf(s.asset) }) },
  { name: 'inspect_plot', description: 'Surroundings: value of nearby decoration and the number of nearby attractions.', inputSchema: noArgs, run: (s) => ({ surroundingsValue: s.surroundingsValue, nearbyAttractions: s.nearbyAttractions }) },
  { name: 'validate_accessibility', description: 'Whether visitors can reach the building by road.', inputSchema: noArgs, run: (s) => ({ roadAccess: s.roadAccess }) },
  { name: 'calculate_capacity', description: 'How many guests fit at the same time.', inputSchema: noArgs, run: (s) => ({ capacity: capacity(s) }) },
  { name: 'calculate_production', description: 'How many items can be made or sold per day.', inputSchema: noArgs, run: (s) => ({ dailyOutput: production(s) }) },
  { name: 'calculate_operating_cost', description: 'Daily upkeep in Coins.', inputSchema: noArgs, run: (s) => ({ dailyUpkeep: upkeep(s) }) },
  { name: 'calculate_investment_value', description: 'Coins paid for the building, and how much of its floor is fitted out (fittings themselves cost nothing).', inputSchema: noArgs, run: (s) => ({ building: s.asset.cost, floorUse: Math.round(floorUse(s.asset, s.facilities) * 100) / 100 }) },
  { name: 'evaluate_quality', description: 'Service quality from 0 to 1, from facility investment, access and surroundings.', inputSchema: noArgs, run: (s) => ({ quality: quality(s) }) },
  { name: 'evaluate_attraction', description: 'How strongly the place draws visitors by itself, 0 to 100.', inputSchema: noArgs, run: (s) => ({ attraction: attraction(s) }) },
  { name: 'validate_offer', description: 'Whether one kind of product, service or admission is possible here, and what is missing.', inputSchema: kindArg, run: (s, a) => (OFFER_KINDS.includes(a.kind as OfferKind) ? checkOffer(s, a.kind as OfferKind) : { ok: false, needs: ['unknown kind'] }) },
  { name: 'calculate_price_range', description: 'Allowed price range and cost per sale for one kind of offer.', inputSchema: kindArg, run: (s, a) => (OFFER_KINDS.includes(a.kind as OfferKind) ? priceRange(s, a.kind as OfferKind, cleanScale(a.scale)) : null) },
  {
    name: 'calculate_daily_limit',
    description: 'Most sales per day for one item of a kind, given how many items share the same kitchen or shelves.',
    inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: OFFER_KINDS }, sharing: { type: 'integer', minimum: 1 } }, required: ['kind'] },
    run: (s, a) => (OFFER_KINDS.includes(a.kind as OfferKind) ? { dailyLimit: Math.max(1, dailyLimit(s, a.kind as OfferKind, typeof a.sharing === 'number' ? a.sharing : 1, cleanScale(a.scale))) } : null),
  },
  { name: 'measure_floor', description: 'Floor plan: the lot, the interior floor in tiles, what is installed, and the floor still free.', inputSchema: noArgs, run: (s) => floorPlan(s) },
  { name: 'calculate_menu_slots', description: 'How many different items fit on the menu (kitchen) and on display (shelves).', inputSchema: noArgs, run: (s) => menuSlots(s) },
  {
    name: 'plan_floor',
    description: 'Works out which facilities fit this floor for a list of wanted offers, what still has to be installed and what it costs.',
    inputSchema: { type: 'object', properties: { offers: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, kind: { type: 'string', enum: OFFER_KINDS } }, required: ['name', 'kind'] } } }, required: ['offers'] },
    run: (s, a) => {
      const list = (Array.isArray(a.offers) ? a.offers : []).filter((o): o is { name: string; kind: OfferKind } => !!o && typeof o === 'object' && OFFER_KINDS.includes((o as { kind?: unknown }).kind as OfferKind)).map((o) => ({ name: String(o.name ?? ''), kind: o.kind }));
      return planFloor(s, list);
    },
  },
];

const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** MCP `tools/call`: runs a tool by name against a snapshot. */
export const callTool = (snapshot: BusinessSnapshot, name: string, args: Record<string, unknown> = {}): unknown => {
  const tool = TOOL_BY_NAME.get(name);
  if (!tool) throw new Error(`unknown tool ${name}`);
  return tool.run(snapshot, args);
};

// ------------------------------------------------------------- mock interpreter

/**
 * Keyword interpreter used when no LLM is configured (the standalone game, and the settlement's fallback when a
 * building opens by itself). It finds the things a description names and sorts each into an offer kind. Clearly a
 * mock: unknown wording is simply not recognised. Deterministic: the same words always make the same menu.
 *
 * - A thing named ("pasta and steak", "computers and laptops") is an offer of its own, called by its name.
 * - A place named without its wares ("Seaside Cafe", "Bakery", "electronics store") sells what such a place sells.
 * - A night's stay is priced as lodging, and a phone as electronics, not like a cup of coffee.
 */
/** Words that name the place rather than a thing it sells; used only when nothing more specific is found. */
const VENUE_WORDS = new Set(['cafe', 'café', 'restaurant', 'diner', 'bistro', 'shop', 'store', 'bakery', 'market', 'vending', 'hotel', 'resort', 'motel', 'inn', 'lodge', 'hostel', 'guesthouse',
  'museum', 'gallery', 'aquarium', 'theater', 'theatre', 'cinema', 'food', 'drink', 'goods',
  '카페', '레스토랑', '식당', '상점', '호텔', '리조트', '모텔', '펜션', '여관', '민박', '자판기', '박물관', '미술관', '아쿠아리움', '극장']);

const GENERIC_SHOP_WORDS = new Set(['shop', 'store', '상점']);
/** Kinds of goods rather than goods: they name the offer only when nothing more particular is listed. */
const GOODS_CATEGORIES = new Set(['electronics', 'appliance']);

/** What a place sells when its description names only the place. English and Korean, so the menu reads like the request. */
const VENUE_MENUS: readonly { words: readonly string[]; en: readonly ProposedOffer[]; ko: readonly ProposedOffer[] }[] = [
  { words: ['cafe', 'café', 'coffeehouse', '카페'], en: [{ name: 'Coffee', kind: 'drink' }, { name: 'Cake', kind: 'dessert' }], ko: [{ name: '커피', kind: 'drink' }, { name: '케이크', kind: 'dessert' }] },
  { words: ['bakery', '베이커리'], en: [{ name: 'Bread', kind: 'dessert' }, { name: 'Pastry', kind: 'dessert' }], ko: [{ name: '빵', kind: 'dessert' }] },
  { words: ['restaurant', 'diner', 'bistro', '레스토랑', '식당'], en: [{ name: 'Daily Special', kind: 'meal' }], ko: [{ name: '오늘의 요리', kind: 'meal' }] },
  { words: ['market', '매점'], en: [{ name: 'Fresh Fruit', kind: 'grocery' }, { name: 'Vegetables', kind: 'grocery' }], ko: [{ name: '과일', kind: 'grocery' }, { name: '채소', kind: 'grocery' }] },
  { words: ['vending', '자판기'], en: [{ name: 'Cola', kind: 'beverage' }], ko: [{ name: '콜라', kind: 'beverage' }] },
];

/** The usual name of what a word stands for: a flower shop sells flowers, a ferris wheel sells rides. */
const ITEM_NAMES: Record<string, string> = {
  flower: 'Flowers', flowers: 'Flowers', florist: 'Flowers', 'flower shop': 'Flowers', bookstore: 'Books', book: 'Books', books: 'Books',
  'library shop': 'Books', toy: 'Toys', toys: 'Toys', toyshop: 'Toys', souvenir: 'Souvenirs', souvenirs: 'Souvenirs', gift: 'Gifts',
  gifts: 'Gifts', postcard: 'Postcards', postcards: 'Postcards', candle: 'Candles', candles: 'Candles', pet: 'Pets', pets: 'Pets',
  shoe: 'Shoes', shoes: 'Shoes', electronics: 'Electronics', electronic: 'Electronics', appliance: 'Appliances', appliances: 'Appliances',
  computer: 'Computers', computers: 'Computers', laptop: 'Laptops', laptops: 'Laptops', phone: 'Phones', phones: 'Phones',
  smartphone: 'Smartphones', smartphones: 'Smartphones', tablet: 'Tablets', tablets: 'Tablets', camera: 'Cameras', cameras: 'Cameras',
  tv: 'Televisions', tvs: 'Televisions', television: 'Televisions', televisions: 'Televisions',
  ferris: 'Ferris Wheel Ride', carousel: 'Carousel Ride', 'roller coaster': 'Roller Coaster Ride',
  'ice cream': 'Ice Cream', 'lemonade stand': 'Lemonade', 'water bottle': 'Bottled Water', 'sea life': 'Sea Life',
  '꽃집': '꽃', '서점': '책', '옷가게': '옷', '신발가게': '신발',
};

/** A place to stay, named for what kind of place it is. */
const LODGINGS: readonly [RegExp, string][] = [
  [/\bresort\b|리조트/u, 'Resort'], [/\bhotel\b|호텔/u, 'Hotel'], [/\bmotel\b|모텔/u, 'Motel'], [/\bhostel\b/u, 'Hostel'], [/\binn\b|여관/u, 'Inn'],
  [/\blodge\b/u, 'Lodge'], [/\bguesthouse\b|민박/u, 'Guesthouse'], [/펜션/u, 'Pension'],
];

const HANGUL = /[ㄱ-ㆎ가-힣]/u;

/** Words before an item that say nothing about it ("we serve", "a cozy"), and the break a comma leaves. */
const FILLER = new Set(['|', 'a', 'an', 'the', 'and', 'or', 'we', 'i', 'our', 'some', 'by', 'to', 'in', 'is', 'of', 'with', 'also', 'plus', 'for',
  'sell', 'sells', 'selling', 'serve', 'serves', 'serving', 'offer', 'offers', 'offering', 'make', 'makes', 'making', 'bake', 'bakes', 'baking',
  'brew', 'brews', 'brewing', 'feature', 'features', 'featuring', 'has', 'have', 'having',
  'cozy', 'cosy', 'small', 'little', 'tiny', 'big', 'large', 'nice', 'lovely', 'local', 'famous', 'great', 'best', 'good', 'delicious', 'tasty', 'fancy', 'cheap',
  // How a place looks is not what it sells: "ship-shaped resort" offers a resort, not a "shaped resort".
  'shaped', 'themed', 'style', 'styled', 'like', '모양', '모양의', '형태', '형태의', '스타일', '스타일의', '테마', '테마의', '풍', '풍의']);

/** How big a purchase a named thing is. A phone is not bought like a coffee, nor a night at a resort. */
const LUXURY_ITEMS = /\b(computers?|laptops?|(smart)?phones?|tablets?|tvs?|televisions?|electronics?|appliances?|cameras?|jewel\w*|diamonds?|gold|pianos?|cars?)\b|전자|컴퓨터|노트북|휴대폰|스마트폰|보석|자동차/u;
const PREMIUM_ITEMS = /\b(pets?|pupp(y|ies)|kittens?|shoes?|clothes|clothing|furniture|bikes?|bicycles?|watch(es)?|handbags?)\b|반려|강아지|신발|옷|가구|자전거|가방/u;
const NICE_ITEMS = /\b(books?|toys?|flowers?|gifts?|bouquets?|pizza|pasta|steak|sushi|seafood|lobster|daily special)\b|책|장난감|꽃|선물|오늘의 요리/u;
const offerTier = (name: string, kind: OfferKind, text: string): PriceTier => {
  if (kind === 'lodging') return /\b(resort|suites?|villa|luxury)\b|리조트|스위트/u.test(text) ? 'premium' : 'nice';
  const n = ` ${name.toLowerCase()} `;
  return LUXURY_ITEMS.test(n) ? 'luxury' : PREMIUM_ITEMS.test(n) ? 'premium' : NICE_ITEMS.test(n) ? 'nice' : 'everyday';
};

export const mockInterpreter: Interpreter = {
  name: 'mock-keywords',
  isMock: true,
  interpret: (description) => {
    // A list ("coffee, cake and sandwiches") keeps its commas as breaks, so "cake" is not taken for "coffee cake".
    const text = description.toLowerCase().replace(/[,.;:!?/&+()]/g, ' | ').replace(/[^\p{L}\p{N}\s'|-]/gu, ' ');
    const words = text.split(/\s+/).filter(Boolean);
    const mentions = (key: string): boolean => HANGUL.test(key) ? text.includes(key)
      : words.some((_, i) => key.split(' ').every((p, j) => words[i + j] === p));
    type Hit = { index: number; pos: number; word: string; length: number };
    const found = new Map<OfferKind, ProposedOffer[]>();
    const add = (offer: ProposedOffer): void => {
      const list = found.get(offer.kind as OfferKind) ?? [];
      if (list.some(o => o.name.toLowerCase() === offer.name.toLowerCase())) return;
      if (list.length >= (OFFER_RULES[offer.kind as OfferKind].mode === 'product' ? 3 : 1)) return;
      list.push(offer);
      found.set(offer.kind as OfferKind, list);
    };
    /** Kinds whose only mention is the name of a place ("a cafe"), and that mention. */
    const venueOnly = new Map<OfferKind, Hit>();
    let genericShop: ProposedOffer | undefined;
    const petRetail = /\bpet\s+(?:shop|store)\b|펫샵|애완동물\s*(?:가게|상점)/u.test(text);
    for (const kind of OFFER_KINDS) {
      if (kind === 'animal_experience' && petRetail && !/petting|play\s+with|encounter|체험|교감/u.test(text)) continue;
      // Every place a keyword of this kind occurs.
      const hits: Hit[] = [];
      for (const key of OFFER_RULES[kind].words) {
        const parts = key.split(' ');
        for (let i = 0; i + parts.length <= words.length; i++) {
          // Exact word, a plural/suffix form ("cakes"), or a compound ending in the keyword ("cheesecake").
          if (parts.every((p, j) => words[i + j] === p || (j === parts.length - 1 && words[i + j].startsWith(p) && words[i + j].length <= p.length + 2) || (parts.length === 1 && p.length >= 4 && words[i].endsWith(p)))) {
            hits.push({ index: i + parts.length - 1, pos: i, word: key, length: parts.length });
          }
        }
        if (/[^\u0000-\u007f]/.test(key) && text.includes(key) && !hits.some((h) => h.word === key)) hits.push({ index: -1, pos: words.length + text.indexOf(key), word: key, length: 1 });
      }
      if (hits.length === 0) continue;
      hits.sort((a, b) => a.pos - b.pos);
      if (kind === 'lodging') {
        // One kind of stay per place, named for the place and priced as a night's lodging.
        const lodging = LODGINGS.find(([pattern]) => pattern.test(text))?.[1];
        add({ name: lodging ? `${lodging} Room` : 'Room', kind, tier: offerTier('room', kind, text) });
        continue;
      }
      const venueWords = kind === 'goods' ? GENERIC_SHOP_WORDS : VENUE_WORDS;
      let items = hits.filter((h) => !venueWords.has(h.word));
      // "An electronics store selling laptops" sells laptops; "an electronics store" sells electronics.
      if (kind === 'goods' && items.some(h => !GOODS_CATEGORIES.has(h.word))) items = items.filter(h => !GOODS_CATEGORIES.has(h.word));
      if (items.length === 0) {
        const venue = hits[0];
        if (kind !== 'goods') {
          venueOnly.set(kind, venue);
          continue;
        }
        // "A pet store" sells pets; a shop that names nothing sells goods, unless the rest of its description says what.
        const noun = venue.index > 0 ? words[venue.index - 1] : '';
        const name = noun && !FILLER.has(noun) ? ITEM_NAMES[noun] ?? noun : '';
        if (name && retailPurpose(name, undefined) !== 'general') add({ name, kind, tier: offerTier(name, kind, text) });
        else genericShop = { name: 'Goods', kind, tier: 'everyday' };
        continue;
      }
      for (const hit of items) {
        const said = hit.index >= 0 ? words.slice(hit.index - hit.length + 1, hit.index + 1).join(' ') : hit.word;
        const usual = ITEM_NAMES[hit.word] ?? ITEM_NAMES[said];
        // Name it after the keyword plus one describing word in front ("strawberry latte"), unless it has a usual name.
        const before = hit.index >= hit.length ? words[hit.index - hit.length] : '';
        const name = usual ?? (before && !FILLER.has(before) && !VENUE_WORDS.has(before) ? `${before} ${said}` : said);
        add({ name, kind, tier: offerTier(name, kind, text) });
      }
    }
    // A place that names only itself sells what such a place sells, for the kinds nothing more particular was said of.
    for (const menu of VENUE_MENUS) {
      const word = menu.words.find(mentions);
      if (!word) continue;
      const offers = HANGUL.test(word) ? menu.ko : menu.en;
      const kinds = new Set(offers.map(o => o.kind as OfferKind));
      const unnamed = [...kinds].every(kind => !found.has(kind));
      for (const offer of offers) {
        const kind = offer.kind as OfferKind;
        if (unnamed || (venueOnly.has(kind) && !found.has(kind))) add({ ...offer, tier: offerTier(offer.name, kind, text) });
      }
    }
    // Whatever is still known only by the place's name is sold under that name.
    for (const [kind, hit] of venueOnly) {
      if (found.has(kind)) continue;
      const said = hit.index >= 0 ? words[hit.index] : hit.word;
      const before = hit.index > 0 ? words[hit.index - 1] : '';
      const name = ITEM_NAMES[said] ?? (before && !FILLER.has(before) && hit.length === 1 ? `${before} ${said}` : said);
      add({ name, kind, tier: offerTier(name, kind, text) });
    }
    const offers = OFFER_KINDS.flatMap(kind => found.get(kind) ?? []);
    if (offers.length === 0 && genericShop) offers.push(genericShop);
    const first = offers[0]?.kind;
    const place = words.find((w) => VENUE_WORDS.has(w) && !['food', 'drink', 'goods'].includes(w));
    return { label: place ?? (first ? first.replace('_', ' ') : 'landmark'), offers };
  },
};

/** Words that say what kind of place something is, not which one: the keyword rules' labels, and the kinds of offer. */
const KIND_LABELS = new Set([...VENUE_WORDS, ...OFFER_KINDS.map(kind => kind.replace('_', ' ')), 'landmark', 'vending']);
/** What a shop is called on its roof: the name it was given, or its building's name when it was only told what kind it is. */
export const shopLabel = (label: string | undefined, buildingName: string): string =>
  !label || KIND_LABELS.has(label.trim().toLowerCase()) ? buildingName : label;

// --------------------------------------------------------------------- compile

const cleanText = (v: unknown, max: number): string =>
  (typeof v === 'string' ? v : '')
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

const titleCase = (s: string): string => s.replace(/(^|\s)\p{L}/gu, (m) => m.toUpperCase());

/**
 * Turns an interpreter's proposal into a license. Nothing in the proposal is
 * trusted: kinds must be known, and approval, capacity, upkeep and prices come
 * only from the tools. A proposal can never state numbers.
 */
export const compileBusiness = (snapshot: BusinessSnapshot, proposalRaw: unknown, interpreterName: string, previous?: ApprovedOffer[]): ValidationReport => {
  const toolCalls: ToolCall[] = [];
  const call = (tool: string, args: Record<string, unknown> = {}): unknown => {
    const result = callTool(snapshot, tool, args);
    toolCalls.push({ tool, args, result });
    return result;
  };
  const building = call('inspect_building') as { usableArea: number; hasInterior: boolean };
  call('inspect_asset_metadata');
  const fac = call('inspect_facilities') as { usedArea: number; usableArea: number };
  call('validate_accessibility');
  const cap = (call('calculate_capacity') as { capacity: number }).capacity;
  const upk = (call('calculate_operating_cost') as { dailyUpkeep: number }).dailyUpkeep;
  const q = (call('evaluate_quality') as { quality: number }).quality;
  const attr = (call('evaluate_attraction') as { attraction: number }).attraction;

  const floor = call('measure_floor') as FloorPlan;
  const slots = call('calculate_menu_slots') as { menu: number; display: number };

  const proposal = (proposalRaw && typeof proposalRaw === 'object' ? proposalRaw : {}) as Partial<Proposal>;
  const offersIn = Array.isArray(proposal.offers) ? proposal.offers.slice(0, 12) : [];
  const approved: ApprovedOffer[] = [];
  const rejected: RejectedOffer[] = [];
  const overbuilt = fac.usedArea > fac.usableArea + 1e-6;

  // Pass 1: which proposed items are possible at all, and do they fit on the menu or the shelves?
  type Candidate = { name: string; kind: OfferKind; id: string; tier: PriceTier; scale: number; purpose?: RetailPurpose };
  const candidates: Candidate[] = [];
  const wanted: { name: string; kind: OfferKind }[] = [];
  const seenNames = new Set<string>();
  const perKind = new Map<OfferKind, number>();
  let onMenu = 0;
  let onDisplay = 0;
  for (const raw of offersIn) {
    const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<ProposedOffer>;
    const name = titleCase(cleanText(o.name, 40)) || 'Unnamed';
    if (typeof o.kind !== 'string' || !OFFER_KINDS.includes(o.kind as OfferKind)) {
      rejected.push({ name, reason: 'This is not something a building can offer yet.', needs: [] });
      continue;
    }
    const kind = o.kind as OfferKind;
    const product = OFFER_RULES[kind].mode === 'product';
    // The same thing twice, or a second ticket / stay of the same kind, is one offer.
    if (seenNames.has(`${kind}:${name.toLowerCase()}`) || (!product && perKind.has(kind))) continue;
    seenNames.add(`${kind}:${name.toLowerCase()}`);
    if (!building.hasInterior) {
      rejected.push({ name, reason: 'This object has no interior, so it cannot host a business. It can still attract visitors.', needs: [] });
      continue;
    }
    wanted.push({ name, kind });
    if (overbuilt) {
      rejected.push({ name, reason: `The facilities need ${fac.usedArea} tiles of floor but the building has ${fac.usableArea}.`, needs: ['fewer facilities or a larger building'] });
      continue;
    }
    const check = call('validate_offer', { kind }) as { ok: boolean; needs: string[] };
    if (!check.ok) {
      rejected.push({ name, reason: 'The building is missing what this needs.', needs: check.needs });
      continue;
    }
    if (usesKitchen(kind) && onMenu >= slots.menu) {
      rejected.push({ name, reason: `The kitchen here can keep ${slots.menu} different things on the menu, and they are taken.`, needs: [`${FACILITIES.kitchen.name} x1`] });
      continue;
    }
    if (onShelf(kind) && onDisplay >= slots.display) {
      rejected.push({ name, reason: `The shelves here can show ${slots.display} different things, and they are full.`, needs: [`${FACILITIES.counter.name} x1`] });
      continue;
    }
    if (usesKitchen(kind)) onMenu++;
    if (onShelf(kind)) onDisplay++;
    const n = (perKind.get(kind) ?? 0) + 1;
    perKind.set(kind, n);
    const catalog = snapshot.benchmarks ?? BENCHMARKS;
    const normalizedName = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const item = catalog.items.find((entry) => entry.names.some((alias) => normalizedName === alias || normalizedName.endsWith(' ' + alias)));
    const scale = OFFER_RULES[kind].mode === 'admission' ? 1
      : item?.scale ?? (kind === 'beverage' || kind === 'drink' ? 1 : catalog.tierScale[tierOf(o.tier)]);
    // The offer ID also indexes prepaid inventory, daily sales and the owner's price.
    // Keep the ID when the menu changes order or an old machine drink is reclassified.
    const matching = previous?.find((p) => p.name.toLowerCase() === name.toLowerCase() &&
      (p.kind === kind || (snapshot.asset.vending && kind === 'beverage' && p.kind === 'drink'))) ??
      (OFFER_RULES[kind].mode === 'admission' && isMuseumDesign(snapshot.asset) ? previous?.find(p => p.kind === kind) : undefined);
    let id = matching?.id ?? kind;
    if (!matching) {
      let suffix = 1;
      while (previous?.some(p => p.id === id) || candidates.some(c => c.id === id)) id = `${kind}-${++suffix}`;
    }
    const purpose = kind === 'goods' ? retailPurpose(name, o.purpose, catalog.retail) : undefined;
    candidates.push({ name, kind, id, tier: tierOfScale(scale), scale, purpose });
  }

  // Pass 2: the items that made it share the kitchen's and the shelves' daily output.
  for (const c of candidates) {
    const sharing = usesKitchen(c.kind) ? onMenu : onShelf(c.kind) ? onDisplay : 1;
    const pr = call('calculate_price_range', { kind: c.kind, scale: c.scale }) as { min: number; max: number; unitCost: number; suggested: number };
    // Whether anything can be served at all is judged without the tier (a shop of one grand piano still opens).
    const servable = dailyLimit(snapshot, c.kind, sharing) >= 1;
    const limit = servable ? (call('calculate_daily_limit', { kind: c.kind, sharing, scale: c.scale }) as { dailyLimit: number }).dailyLimit : 0;
    if (limit < 1) {
      rejected.push({ name: c.name, reason: 'Nobody could be served: there is nowhere for guests to sit or be handed this.', needs: [`${FACILITIES.seating.name} x1`] });
      continue;
    }
    const kept = previous?.find((p) => p.id === c.id)?.price;
    approved.push({
      id: c.id,
      name: c.name,
      kind: c.kind,
      mode: OFFER_RULES[c.kind].mode,
      ...(c.purpose ? { purpose: c.purpose } : {}),
      satisfies: c.purpose ? { ...(snapshot.benchmarks ?? BENCHMARKS).retail[c.purpose].satisfies }
        : Object.fromEntries(Object.entries(OFFER_RULES[c.kind].satisfies).filter(([n]) => (NEEDS as readonly string[]).includes(n))),
      priceRange: [pr.min, pr.max],
      price: clamp(kept ?? pr.suggested, pr.min, pr.max),
      unitCost: pr.unitCost,
      dailyLimit: limit,
      tier: c.tier,
      scale: c.scale,
    });
  }

  // What would make everything asked for possible, on this floor?
  let suggested: SuggestedPlan | null = null;
  if (building.hasInterior && wanted.length > 0) {
    const plan = call('plan_floor', { offers: wanted }) as SuggestedPlan;
    if (plan.adds.length > 0 || plan.dropped.length > 0) suggested = plan;
  }

  const mode: BusinessMode = approved.some((o) => o.mode === 'admission') ? 'venue' : approved.length > 0 ? 'shop' : 'landmark';
  const status = approved.length === 0 ? (rejected.length > 0 ? 'rejected' : 'landmark') : rejected.length > 0 ? 'conditional' : 'approved';
  return {
    rulesVersion: RULES_VERSION,
    interpreter: interpreterName,
    label: titleCase(cleanText(proposal.label, 30)) || 'Landmark',
    mode,
    status,
    approved,
    rejected,
    capacity: cap,
    dailyUpkeep: upk,
    level: levelOf(snapshot),
    staff: staffOf(snapshot),
    quality: q,
    attraction: attr,
    usableArea: fac.usableArea,
    usedArea: fac.usedArea,
    floor,
    location: locationPercent(snapshot),
    reasons: explain(snapshot),
    suggested,
    toolCalls,
  };
};
