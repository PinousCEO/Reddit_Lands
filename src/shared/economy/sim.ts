import { currentTraffic, trafficDraw, competitionOf, proximity, DISTRICT_RULES, localMarkets, originOf } from './district';
import { daypartNeeds, type ResidentialOrigin, type ShopEnvironment } from './environment';
import { arrivalsAt, LANDED_FISH, FREIGHT } from './coast';
import { VISIT_REASONS, wordOfMouth, type FeedbackCounts, type VisitReason } from './feedback';
export { neighborhoodOf } from './district';
import { MEMORY_LENGTH, REGULAR_VISITS, temperament, visitsTo, type VisitMemory } from './residentProfile';
import { createRng, hash2 } from '../core/rng';
import { STAFF } from '../validation/business';
import { MEMORY_SLICES, neighborhoodRests, restPreference, type RestMemory, type SeatRest, type Seating } from './seating';
import { neighborhoodMeeting, recommendationPreference, TIP_SLICES, type Meeting, type meetingSquares, type Recommendations } from './meetings';
import { NEEDS, type Need } from '../model/models';

/**
 * Island economy simulation (pure, deterministic).
 *
 * Time is cut into short slices. In every slice each resident may go out and
 * buy one thing; what they pick depends on their own tastes, the price, the
 * quality of the place and what stands nearby. Money only reaches a player
 * through such purchases, and every offer has a daily limit set by the
 * building's licensed facilities — that limit is what bounds income.
 *
 * Nothing here knows about storage or the clock: the server passes in the
 * state, the businesses and "now", and stores what comes back.
 */

export const SLICE_MS = 30 * 1000;
export const SLICES_PER_DAY = (24 * 60 * 60 * 1000) / SLICE_MS;
/** At most one day is simulated in a single catch-up. */
export const MAX_CATCHUP = SLICES_PER_DAY;
const RECENT_VISITS = 40;

export type SimOffer = {
  id: string;
  name: string;
  mode: 'product' | 'service' | 'admission';
  price: number;
  priceRange: [number, number];
  unitCost: number;
  dailyLimit: number;
  satisfies: Partial<Record<Need, number>>;
  /** How big a purchase it is (1 = everyday). Bigger tickets fit bigger occasions and are bought by fewer people. */
  scale?: number;
};

export type FishMarket = {
  advanceTo(at: number): void;
  stock(dock: string): number;
  sell(dock: string, units: number, pay: (id: string, name: string, net: number, revenue: number, farmId?: string, units?: number) => void): void;
};

export type SimBusiness = {
  /** The pier's fish counter shares local shopping demand and has no standalone shop license. */
  fishCounterOnly?: boolean;
  objectId: string;
  name: string;
  /** Null for founding buildings nobody runs: they attract but earn for no one. */
  operatorId: string | null;
  operatorName: string | null;
  x: number;
  z: number;
  landmark?: boolean;
  /** Stars the shop has earned (see grades.ts). Its attraction already includes what they add. */
  grade?: number;
  /** A home, school, clinic or hall: it sells nothing and brings residents instead. For display; the residents come through `origins`. */
  community?: 'housing' | 'school' | 'health' | 'civic';
  residents?: number;
  lotArea?: number;
  origins?: readonly ResidentialOrigin[];
  environment?: ShopEnvironment;
  attraction: number;
  quality: number;
  dailyUpkeep: number;
  offers: SimOffer[];
  /** What the place calls itself ("Cat Cafe"), and how many guests fit. Not used by the simulation. */
  label?: string;
  capacity?: number;
  /** Slice in which it got its first license, if it has one. */
  openedSlice?: number | null;
  /** Extra pull from benches, signs, lamps and the like nearby, 0..0.15 (see amenity.ts). */
  amenity?: number;
  /** The things that give it, strongest first (for display). */
  amenityFrom?: string[];
  /** For display only: storeys, how many it may have, the price of the next, and staff. */
  floors?: number;
  maxFloors?: number;
  nextFloorCost?: number | null;
  staff?: number;
  /** Has stock bought ahead (handled by the server at settlement; the simulation does not look at it). */
  stocked?: boolean;
  /** Mini-game crowns its operator holds on this island (fishing record, best golfer): residents come to see it. */
  crown?: readonly string[];
};

export type BizStats = { visitors: number; sales: number; revenue: number; costs: number; upkeep: number; sold: Record<string, number>; feedback?: FeedbackCounts };
export type Visit = { slice: number; resident: number; objectId: string; offer: string | null; price: number; reason?: VisitReason; skippedId?: string; stayedHome?: boolean; likesShop?: boolean;
  /** On a shop's receipts: who ran it when the sale was made (a buyer is shown only their own). */
  operator?: string };

type NeedTimes = Partial<Record<Need, number>>;
type LastStop = { objectId: string; slice: number };
/** One operator's day at one place: guests, paid sales, what sold, and the Coins it brought them (revenue, and net of every cost). */
export type OwnerSite = { visits: number; offers: string[]; sales?: number; revenue?: number; net?: number };
export type OwnerBooks = Record<string, { name: string; net: number; revenue: number; visitors?: number; sales?: number;
  sites?: Record<string, OwnerSite> }>;

export type EcoState = {
  v: 1;
  /** Last slice that has been simulated. */
  lastSlice: number;
  day: number;
  population: number;
  today: Record<string, BizStats>;
  yesterday: Record<string, BizStats> | null;
  recent: Visit[];
  patronage?: VisitMemory;
  restMemory?: RestMemory;
  recommendations?: Recommendations;
  meeting?: Meeting;
  rests?: SeatRest[];
  shopReceipts?: Record<string, Visit[]>;
  firstSales?: Record<string, Visit>;
  /** Earliest opening for which complete receipt history is available. */
  firstSalesSince?: number;
  /**
   * Who has just had what: resident index -> [index of the need they satisfied, slice]. Somebody who just had a
   * drink is not thirsty again for a while, whoever sells the next one. Only recent entries are kept.
   */
  sated?: Record<string, [number, number]>; // legacy one-need memory
  meals?: Record<string, NeedTimes>;
  stops?: Record<string, LastStop>;
  /** Fractions of a Coin from completed staff shifts, in 1/SLICES_PER_DAY units. */
  wageRemainders?: Record<string, number>;
  ownerBooks?: OwnerBooks;
  yesterdayOwnerBooks?: OwnerBooks;
  /**
   * The owner books also hold each place's day (sites[...].visits, .sales, .revenue and .net). A place that changed
   * hands shows its new operator only their own guests, sales and money there; the day before the handover stays in the
   * seller's books. (The place's whole day, in `today`, still fills its grade gauge and the island's totals.)
   */
  placeBooks?: true;
};

export const sliceOf = (nowMs: number): number => Math.floor(nowMs / SLICE_MS);
export const dayOf = (slice: number): number => Math.floor(slice / SLICES_PER_DAY);

export const newEcoState = (nowSlice: number): EcoState => ({ v: 1, lastSlice: nowSlice, day: dayOf(nowSlice), population: 0, today: {}, yesterday: null, recent: [], firstSales: {}, firstSalesSince: nowSlice });

const emptyStats = (): BizStats => ({ visitors: 0, sales: 0, revenue: 0, costs: 0, upkeep: 0, sold: {} });

/**
 * What kind of day it is on the island. Every island has its own calendar,
 * fixed by its seed, so everybody on it sees the same day and tomorrow's can
 * be announced. A day changes how many people are about and what they are after;
 * it never touches prices or limits.
 */
export type IslandEventId = 'calm' | 'market' | 'festival' | 'rain' | 'holiday' | 'ferry';
export type IslandEvent = {
  id: IslandEventId;
  /** How often residents go out, against a calm day. */
  outings: number;
  /** How many people are on the island, against a calm day. */
  crowd: number;
  /** Needs that are on people's minds more than usual. */
  cravings: Partial<Record<Need, number>>;
};
export const ISLAND_EVENTS: Record<IslandEventId, IslandEvent> = {
  calm: { id: 'calm', outings: 1, crowd: 1, cravings: {} },
  // Market day: everybody is out shopping for food.
  market: { id: 'market', outings: 1.15, crowd: 1, cravings: { hunger: 1.8, thirst: 1.4 } },
  // Festival: fun, shows and art; the streets are full.
  festival: { id: 'festival', outings: 1.3, crowd: 1.1, cravings: { fun: 1.9, culture: 1.6, art: 1.5, social: 1.5 } },
  // Rain: fewer people out, and those who are want somewhere warm to sit.
  rain: { id: 'rain', outings: 0.7, crowd: 1, cravings: { rest: 1.9, thirst: 1.5, knowledge: 1.3 } },
  // Holiday: nobody works, everybody strolls.
  holiday: { id: 'holiday', outings: 1.35, crowd: 1, cravings: { luxury: 1.5, nature: 1.5, adventure: 1.4 } },
  // The ferry is in: day visitors from the mainland.
  ferry: { id: 'ferry', outings: 1, crowd: 1.3, cravings: { luxury: 1.4, adventure: 1.3 } },
};
const EVENT_ORDER: IslandEventId[] = ['market', 'festival', 'rain', 'holiday', 'ferry'];
/** Four days in ten are ordinary; the rest are spread evenly over the special days. */
export const eventFor = (seed: number, day: number): IslandEvent => {
  const roll = hash2(day, 4177, seed);
  if (roll < 0.4) return ISLAND_EVENTS.calm;
  return ISLAND_EVENTS[EVENT_ORDER[Math.min(EVENT_ORDER.length - 1, Math.floor(((roll - 0.4) / 0.6) * EVENT_ORDER.length))]];
};

/** Most people an island's economy counts (the screen shows fewer). */
export const MAX_POPULATION = 600;
/** People a new business brings to the island: more to do means more people, so a growing island stays worth building on. */
export const PEOPLE_PER_BUSINESS = 6;

/**
 * A place people talk about brings people. Every shop or landmark that drew more than an ordinary day's visitors
 * yesterday adds newcomers today: a few for a busy place, up to FAME.residents for one the whole island goes to.
 * It is counted from yesterday's closed books, so it changes once a day and cannot be chased within one.
 */
export const FAME = { residents: 8, ordinary: 80, crowd: 400 } as const;
export const fameResidents = (visitsYesterday: number): number =>
  Math.round(FAME.residents * Math.tanh(Math.max(0, visitsYesterday - FAME.ordinary) / FAME.crowd));

/**
 * People living on / visiting the island. Homes bring them (by the ground they cover), every open business brings
 * a few, sights bring them by their attraction, and well-known places by how busy they were yesterday. It is capped.
 */
export const populationFor = (businesses: readonly SimBusiness[], yesterday?: Record<string, BizStats> | null, at = Infinity): number => {
  const reachable = businesses.filter(b => !b.environment || b.environment.travel.some(distance => distance >= 0));
  const licensed = reachable.filter(b => b.offers.length > 0 && !b.fishCounterOnly).length;
  const attraction = reachable.reduce((sum, b) => sum + b.attraction, 0);
  const housing = (businesses[0]?.origins ?? []).reduce((sum, home) => sum + home.weight, 0);
  const newResidents = Math.max(0, housing - DISTRICT_RULES.initialHousingWeight) * DISTRICT_RULES.residentsPerNewHousingWeight;
  const fame = yesterday ? reachable.reduce((sum, b) => sum + fameResidents(yesterday[b.objectId]?.visitors ?? 0), 0) : 0;
  const arrivals = (businesses[0]?.origins ?? []).reduce((sum, home) => sum + arrivalsAt(home.coastalDraw,at), 0);
  return Math.round(Math.min(MAX_POPULATION, 6 + newResidents + arrivals + PEOPLE_PER_BUSINESS * licensed + attraction / 12 + fame));
};

/** A resident's lasting tastes: how much each need matters to them and how they feel about prices. */
export const residentTraits = (seed: number, index: number): { weights: Record<Need, number>; priceSensitivity: number; budget: number } => {
  const weights = {} as Record<Need, number>;
  NEEDS.forEach((n, i) => {
    weights[n] = 0.25 + hash2(index, i, seed + 17) * 0.75;
  });
  // Two favorite needs give each resident a recognisable character (foodie, culture lover...).
  const fav = Math.floor(hash2(index, 91, seed) * NEEDS.length);
  const fav2 = Math.floor(hash2(index, 92, seed) * NEEDS.length);
  weights[NEEDS[fav]] += 0.9;
  weights[NEEDS[fav2]] += 0.5;
  return { weights, priceSensitivity: 0.3 + hash2(index, 93, seed) * 0.9, budget: Math.round(8 + hash2(index, 94, seed) * 34) };
};

/** Below this appeal nobody leaves home for it. */
export const MIN_APPEAL = 0.3;
/** How strongly residents favour the more appealing of two options (1 = in plain proportion). */
export const CHOICE_SHARPNESS = 3;

/** How much a busy neighbourhood (0..0.45) and being new (0..1) multiply the pull of an offer. */
/** A champion's place: "the owner caught the island's biggest fish!" Less than a brand-new opening, and it lasts as long as the crown. */
export const PULL = { near: 2, novelty: 0.6, crown: 0.2 } as const;

/**
 * After a purchase the need it met is quiet for a while and comes back gradually: right after, it is a tenth of
 * its usual weight; after SATIETY.slices (three hours) it is back to normal. So two places that meet the same need
 * (a cafe and a cola machine) share one thirst, while a restaurant and a cola machine each find their own customers.
 */
export const SATIETY = { slices: 360, floor: 0.1 } as const;

/** How much the need of the moment counts against the rest when a resident weighs an offer. */
export const CRAVING = { wanted: 2.6, other: 0.45 } as const;

/** How much of a shop's amenity points (benches, signs...) reaches a resident's choice. Tuned so a well-dressed shop sells about half as much again, not several times more. */
export const AMENITY_WEIGHT = 0.5;

/** How readily residents walk away from a dear price (see simulateSlice). At the top of the range most do. */
export const PRICE_REFUSAL = 1.15;

export type SliceResult = { visits: Visit[]; stats: Record<string, BizStats> };

/** For how long (in slices) a newly opened place counts as new. */
export const NEW_FOR_SLICES = SLICES_PER_DAY * 2;

/** 1 right after opening, fading to 0 over two days: people are curious about a new place. */
export const novelty = (b: SimBusiness, slice: number): number => {
  if (b.openedSlice === undefined || b.openedSlice === null) return 0;
  const age = slice - b.openedSlice;
  return age < 0 ? 0 : Math.max(0, 1 - age / NEW_FOR_SLICES);
};

/** Chance per slice that a resident goes out; a livelier island gets people out more. */
export const OUTINGS = { base: 0.0056, perAttraction: 1 / 55000, maxFromAttraction: 0.0055, newPlaceRush: 0.5 } as const;
const goingOut = (businesses: readonly SimBusiness[], slice: number): number => {
  const attraction = businesses.reduce((s, b) => s + b.attraction, 0);
  // A resident goes out about every two hours, a little more on an island with much to see. Spread over
  // a real day this is far less than a shop can serve (see FACILITIES), so what a shop sells is decided
  // by its price, its quality and its neighbours, all day long, never by running out an hour after midnight.
  const usual = OUTINGS.base + Math.min(OUTINGS.maxFromAttraction, attraction * OUTINGS.perAttraction);
  // A place that just opened gets the island talking: people go out more, and the effect fades with its novelty.
  let fresh = 0;
  for (const b of businesses) if (b.offers.length > 0) fresh = Math.max(fresh, novelty(b, slice));
  return usual * (1 + OUTINGS.newPlaceRush * fresh);
};

/**
 * Simulates one slice. `soldToday` carries how much of each offer was already
 * sold today so the daily limits hold across slices; it is updated in place.
 */
export const simulateSlice = (seed: number, slice: number, population: number, businesses: readonly SimBusiness[], today: Record<string, BizStats>, meals: Record<string, NeedTimes> = {}, markets = localMarkets(businesses, null), stops: Record<string, LastStop> = {}, previousDay: Record<string, BizStats> | null = null, fishMarket?: FishMarket, patronage: VisitMemory = {}, restMemory: RestMemory = {}, recommendations: Recommendations = {}): SliceResult => {
  const rng = createRng((Math.imul(seed, 2654435761) ^ slice) >>> 0);
  const visits: Visit[] = [];
  const stats: Record<string, BizStats> = {};
  const touch = (id: string): BizStats => (stats[id] ??= emptyStats());
  if (businesses.length === 0) return { visits, stats };
  const event = eventFor(seed, dayOf(slice));
  const daypart = daypartNeeds(slice, SLICES_PER_DAY);
  const pOut = goingOut(businesses, slice) * event.outings;
  const people = Math.min(MAX_POPULATION, Math.round(population * event.crowd));
  const origins = (businesses[0].origins ?? []).map(home => home.coastalDraw
    ? { ...home, weight: home.weight + arrivalsAt(home.coastalDraw,slice*SLICE_MS) / DISTRICT_RULES.residentsPerNewHousingWeight }
    : home);

  const elapsed = (slice % SLICES_PER_DAY) / SLICES_PER_DAY;
  const conditions = new Map<string, { reputation: number; traffic: number }>();
  const recordFeedback = (id: string, reason: VisitReason): void => {
    const counts = touch(id).feedback ??= {};
    counts[reason] = (counts[reason] ?? 0) + 1;
  };
  for (let r = 0; r < people; r++) {
    if (!rng.chance(pOut)) continue;
    const traits = residentTraits(seed, r);
    const character = temperament(seed, r);
    const origin = originOf(origins, seed, r);
    // One mood for the whole outing: how much they mind prices today, and how big a purchase they are up for.
    // Drawn once, so a shop cannot get around it by listing the same thing twice.
    const thrift = rng.next();
    // What they are after right now: one need, picked by how much each matters to them. A hungry resident
    // heads for food and a bored one for fun, so different kinds of places each find their own customers.
    const meal = meals[r];
    const needWeights = { ...traits.weights };
    for (const n of NEEDS) {
      const last = meal?.[n];
      if (last !== undefined) needWeights[n] *= SATIETY.floor + (1 - SATIETY.floor) * Math.min(1, Math.max(0, slice - last) / SATIETY.slices);
    }
    const mind = (n: Need): number => needWeights[n] * (event.cravings[n] ?? 1) * (daypart[n] ?? 1);
    let pick = rng.next() * NEEDS.reduce((s, n) => s + mind(n), 0);
    let craving: Need = NEEDS[0];
    for (const n of NEEDS) {
      craving = n;
      pick -= mind(n);
      if (pick <= 0) break;
    }
    const appetite = rng.next();
    // Everything worth going to, each with how much it appeals to this resident right now.
    const options: { b: SimBusiness; o: SimOffer | null; need?: Need; u: number; weight: number; reason: VisitReason }[] = [];
    const refusals = new Map<string, VisitReason>();
    let missed: { business: SimBusiness; reason: VisitReason; reach: number } | undefined;
    for (let i = 0; i < businesses.length; i++) {
      const b = businesses[i];
      const market = markets[i];
      const walk = b.environment?.travel[origin] ?? (b.environment ? -1 : 0);
      if (walk < 0 || b.environment?.access === 0) continue;
      const access = (b.environment?.access ?? 1) / (1 + Math.max(0, walk - DISTRICT_RULES.effortlessWalk) * DISTRICT_RULES.walkingCost);
      const previous = stops[r];
      // Someone out on the same errand can stop at the restaurant, then at a nearby machine.
      // Home reachability above still rules out destinations on disconnected land.
      const followOn = previous && slice - previous.slice < DISTRICT_RULES.followOnDuration
        ? DISTRICT_RULES.followOnPull * (market.nearby.get(previous.objectId) ?? 0) * (1 - (slice - previous.slice) / DISTRICT_RULES.followOnDuration)
        : 0;
      // Just going to look at a place costs nothing; landmarks win here.
      let local = conditions.get(b.objectId);
      if (!local) {
        local = { reputation: wordOfMouth(today[b.objectId]?.feedback, previousDay?.[b.objectId]?.feedback, elapsed),
          traffic: trafficDraw(currentTraffic(market, today, elapsed)) };
        conditions.set(b.objectId, local);
      }
      const reputation = local.reputation;
      const near = market.neighborhood.points / 100 + local.traffic + (b.amenity ?? 0) * AMENITY_WEIGHT;
      options.push({ b, o: null, weight: 0, reason: 'otherNeed', u: ((b.attraction / 100) * 0.85 + near * 0.5) * access + rng.next() * 0.25 });
      const start = options.length;
      let blockedNeed: VisitReason | undefined;
      let fulfilledNeed = false;
      const needs = new Map<Need, { sum: number; max: number }>();
      for (let j = 0; j < b.offers.length; j++) {
        const o = b.offers[j];
        const offerMarket = market.offers[j];
        const scale = o.scale ?? 1;
        // A big purchase is saved up for: the budget stretches with it, but only a few are in the market for one today.
        if (o.price > traits.budget * scale) {
          if (offerMarket.need === craving) blockedNeed = 'budget';
          refusals.set(b.objectId, 'budget');
          continue;
        }
        if (scale > 1 && appetite > 1 / scale) continue;
        const sold = (today[b.objectId]?.sold[o.id] ?? 0) + (stats[b.objectId]?.sold[o.id] ?? 0);
        const taken = stats[b.objectId]?.sold[o.id] ?? 0;
        if (sold >= o.dailyLimit || (o.id === LANDED_FISH && taken >= (fishMarket?.stock(b.objectId) ?? 0))) {
          if (offerMarket.need === craving) blockedNeed = 'soldOut';
          refusals.set(b.objectId, 'soldOut');
          continue;
        }
        // Walking away from a high price: the nearer the top of its range, the more people simply will not pay,
        // price-conscious residents most of all. A cheap offer is never refused for its price.
        const dearness = (o.price - o.priceRange[0]) / Math.max(1, o.priceRange[1] - o.priceRange[0]);
        if (dearness > 0 && thrift < dearness * traits.priceSensitivity * PRICE_REFUSAL * (1 - b.quality * 0.3)) {
          if (offerMarket.need === craving) blockedNeed = 'price';
          refusals.set(b.objectId, 'price');
          continue;
        }
        const lastSatisfied = offerMarket.need && meal?.[offerMarket.need];
        if (lastSatisfied !== undefined && slice - lastSatisfied < SATIETY.slices / 2) refusals.set(b.objectId, 'satisfied');
        let match = 0;
        for (const n of NEEDS) match += needWeights[n] * (o.satisfies[n] ?? 0) * (n === craving ? CRAVING.wanted : CRAVING.other);
        // Good places make people care less about the price.
        const priceCost = traits.priceSensitivity * dearness * 0.7 * (1 - b.quality * 0.4);
        // What draws someone to an offer is that it meets what they are after. A good place, a lively street and
        // the buzz of a new opening all make that pull stronger; none of them makes a thirsty person want a sofa.
        const pull = match * (0.6 + 0.8 * b.quality) * (1 + PULL.near * near + PULL.novelty * novelty(b, slice) + (b.crown?.length ? PULL.crown : 0));
        const reason: VisitReason = dearness <= 0.25 ? 'value' : offerMarket.affinity >= 0.13 ? 'scenery' : b.quality >= 0.74 ? 'service' : reputation >= 0.03 ? 'recommendation' : 'bought';
        const u = pull * access * (1 + reputation) * (1 + offerMarket.affinity + offerMarket.complementary + followOn) * (1 - competitionOf(offerMarket, today, stats, origin)) - priceCost + rng.next() * 0.12;
        if (u < MIN_APPEAL || !offerMarket.need) continue;
        if (offerMarket.need === craving) fulfilledNeed = true;
        const weight = u ** CHOICE_SHARPNESS;
        options.push({ b, o, need: offerMarket.need, u, weight, reason });
        const group = needs.get(offerMarket.need) ?? { sum: 0, max: 0 };
        group.sum += weight;
        group.max = Math.max(group.max, weight);
        needs.set(offerMarket.need, group);
      }
      if (!fulfilledNeed && blockedNeed && (!missed || access > missed.reach)) {
        missed = { business: b, reason: blockedNeed, reach: access };
      }
      // A menu serves several errands, but two equivalent drinks do not create two thirsty customers.
      // Within each need its best offer sets the pull and eligible alternatives share it.
      const variety = Math.sqrt(Math.max(1, needs.size));
      for (let j = start; j < options.length; j++) {
        const option = options[j];
        const group = needs.get(option.need!)!;
        option.weight *= group.max / (group.sum * variety);
      }
    }
    // They do not all flock to the single best place: each option is chosen in proportion to its appeal
    // (sharpened, so a clearly better place still gets clearly more). Options too dull to leave home for are out.
    let total = 0;
    for (const c of options) {
      if (!c.o && c.u >= MIN_APPEAL) c.weight = c.u ** CHOICE_SHARPNESS;
      if (c.weight) c.weight *= 1 + Math.max(restPreference(restMemory,r,c.b.objectId,slice),
        recommendationPreference(recommendations,r,c.b.objectId,slice));
      total += c.weight;
    }
    if (total <= 0) {
      if (missed) {
        recordFeedback(missed.business.objectId, missed.reason);
        visits.push({ slice, resident: r, objectId: missed.business.objectId, offer: null, price: 0, reason: missed.reason, stayedHome: true });
      }
      continue;
    }
    let at = rng.next() * total;
    let best: (typeof options)[number] | null = null;
    for (const c of options) {
      if (c.u < MIN_APPEAL) continue;
      best = c;
      at -= c.weight;
      if (at <= 0) break;
    }
    if (!best) continue;
    // On an existing errand a resident may change their mind about two nearby,
    // similarly appealing shops. This never creates an outing or an extra sale.
    const history = patronage[r];
    if (best.b.offers.length && history?.length && hash2(r, slice, seed + 731) < .23) {
      const original = best;
      const preference = (option: typeof original) => {
        const visits = visitsTo(history, option.b.objectId);
        if (character === 'steadfast') return Math.min(4,visits);
        if (character === 'thrifty') return -(option.o?.price ?? 0);
        return novelty(option.b,slice) * 2 - Math.min(3,visits);
      };
      let score = preference(original);
      for (const other of options) {
        if (other.b === original.b || !other.b.offers.length || !other.weight || other.need !== original.need ||
            !!other.o !== !!original.o || other.u < Math.max(MIN_APPEAL, original.u * .85) ||
            Math.hypot(other.b.x - original.b.x, other.b.z - original.b.z) > 6) continue;
        const candidate = preference(other);
        if (candidate > score) { best = other; score = candidate; }
      }
    }
    stops[r] = { objectId: best.b.objectId, slice };
    const s = touch(best.b.objectId);
    s.visitors++;
    if (best.o) {
      // Walking in free of charge is a visit, not a sale: it fills neither the grade gauge nor the sales request.
      if (best.o.price > 0) s.sales++;
      s.revenue += best.o.price;
      s.costs += best.o.unitCost;
      s.sold[best.o.id] = (s.sold[best.o.id] ?? 0) + 1;
      // What this purchase was mostly for is now met.
      if (best.need) (meals[r] ??= {})[best.need] = slice;
    }
    const reason = best.o ? best.reason : refusals.get(best.b.objectId) ?? 'otherNeed';
    if (best.b.offers.length) recordFeedback(best.b.objectId, reason);
    const choice = best;
    const need = choice.need;
    const skipped = need && options.find(c => c.o && c.u >= MIN_APPEAL && c.b !== choice.b && proximity(c.b, choice.b) > 0 && c.need === need);
    if (skipped) recordFeedback(skipped.b.objectId, 'substitute');
    // Read affection for the final destination before this outing enters the resident's history.
    const shop = best.b.objectId;
    const likesShop = best.b.offers.length > 0 && (
      (history && visitsTo(history, shop) >= REGULAR_VISITS) ||
      restPreference(restMemory, r, shop, slice) > 0 ||
      recommendationPreference(recommendations, r, shop, slice) > 0
    );
    visits.push({ reason, ...(likesShop && { likesShop: true }), ...(skipped ? { skippedId: skipped.b.objectId } : {}),
      slice, resident: r, objectId: shop, offer: best.o ? best.o.name : null, price: best.o ? best.o.price : 0 });
  }
  return { visits, stats };
};

const merge = (into: Record<string, BizStats>, add: Record<string, BizStats>): void => {
  for (const [id, s] of Object.entries(add)) {
    const t = (into[id] ??= emptyStats());
    t.visitors += s.visitors;
    t.sales += s.sales;
    t.revenue += s.revenue;
    t.costs += s.costs;
    t.upkeep += s.upkeep;
    if (s.feedback) {
      const counts = t.feedback ??= {};
      for (const reason of VISIT_REASONS) if (s.feedback[reason]) counts[reason] = (counts[reason] ?? 0) + s.feedback[reason]!;
    }
    for (const [k, v] of Object.entries(s.sold)) t.sold[k] = (t.sold[k] ?? 0) + v;
  }
};

export type AdvanceResult = {
  state: EcoState;
  /** Coins to add to (or, if negative, take from) each operator's wallet. */
  payouts: Record<string, number>;
  slicesRun: number;
};

/**
 * Runs the simulation from the last settled slice up to `nowSlice`.
 * Calling it twice for the same slice does nothing the second time, so a
 * settlement can never be paid out twice from the same state.
 */
export const advance = (state: EcoState, seed: number, businesses: readonly SimBusiness[], nowSlice: number, fishMarket?: FishMarket, seating?: Seating, squares?: ReturnType<typeof meetingSquares>): AdvanceResult => {
  const payouts: Record<string, number> = {};
  if (nowSlice <= state.lastSlice) return { state, payouts, slicesRun: 0 };
  const from = Math.max(state.lastSlice + 1, nowSlice - MAX_CATCHUP + 1);
  const meals = structuredClone(state.meals ?? {});
  for (const [resident, [index, when]] of Object.entries(state.sated ?? {})) {
    if (NEEDS[index]) (meals[resident] ??= {})[NEEDS[index]] = when;
  }
  const stops = { ...state.stops };
  const patronage = structuredClone(state.patronage ?? {});
  const restMemory = { ...state.restMemory };
  const recommendations = { ...state.recommendations };
  const homeIndices = new Map<number, number>();
  const homeOf = (id: number) => {
    if (!homeIndices.has(id)) homeIndices.set(id, originOf(businesses[0]?.origins ?? [], seed, id));
    return Math.max(0, homeIndices.get(id)!);
  };
  const openShops = new Set(businesses.filter(b => b.offers.length).map(b => b.objectId));
  const shopReceipts: Record<string, Visit[]> = {};
  const operators = new Map(businesses.flatMap(b => b.operatorId ? [[b.objectId, b.operatorId] as const] : []));
  const firstSales: Record<string, Visit> = {};
  const firstSalesSince = state.firstSalesSince ?? state.lastSlice;
  for (const b of businesses) {
    if (!b.offers.length) continue;
    const previous = state.shopReceipts?.[b.objectId] ?? state.recent.filter(v => v.objectId === b.objectId && v.offer && v.price > 0);
    shopReceipts[b.objectId] = previous.slice(-6);
    if (state.firstSales?.[b.objectId]) firstSales[b.objectId] = state.firstSales[b.objectId];
  }
  const next: EcoState = { ...state, today: structuredClone(state.today), recent: [...state.recent], shopReceipts, firstSales, firstSalesSince, population: populationFor(businesses, state.yesterday), meals, stops, patronage,
    wageRemainders: { ...state.wageRemainders },
    ownerBooks: structuredClone(state.ownerBooks ?? ownerBooksFor(state.today, businesses)),
    yesterdayOwnerBooks: structuredClone(state.yesterdayOwnerBooks ?? ownerBooksFor(state.yesterday ?? {}, businesses)) };
  delete next.sated;
  if (!next.placeBooks) {
    // Books from before places were kept per operator: whoever runs a place now is credited with its day so far.
    placeBooksFrom(next.ownerBooks!, next.today, businesses);
    placeBooksFrom(next.yesterdayOwnerBooks!, next.yesterday ?? {}, businesses);
    next.placeBooks = true;
  }
  /** Credits (or charges) an operator for what happened at one place. */
  const pay = (b: Pick<SimBusiness, 'operatorId' | 'operatorName'>, place: string, amount: number, revenue = 0, visitors = 0, sales = 0): void => {
    if (!b.operatorId || (!amount && !revenue && !visitors && !sales) || !next.ownerBooks) return;
    if (amount || revenue) payouts[b.operatorId] = (payouts[b.operatorId] ?? 0) + amount;
    const account = next.ownerBooks[b.operatorId] ??= { name: b.operatorName ?? 'someone', net: 0, revenue: 0, visitors: 0, sales: 0, sites: {} };
    // Earlier versions did not attribute guest counts to operators. Keep that day unknown.
    if (account.visitors !== undefined) account.visitors += visitors;
    if (account.sales !== undefined) account.sales += sales;
    account.net += amount;
    account.revenue += revenue;
    if (!amount && !revenue) return;
    const site = (account.sites ??= {})[place] ??= { visits: 0, offers: [] };
    site.net = (site.net ?? 0) + amount;
    site.revenue = (site.revenue ?? 0) + revenue;
  };
  let markets = localMarkets(businesses, next.yesterday);
  const hasCoastalArrivals = businesses[0]?.origins?.some(home => home.coastalDraw);
  for (let slice = from; slice <= nowSlice; slice++) {
    const day = dayOf(slice);
    if (day !== next.day) {
      // A new day: yesterday's books close, and upkeep for the new day is due.
      next.yesterday = day === next.day + 1 ? next.today : null;
      markets = localMarkets(businesses, next.yesterday);
      next.yesterdayOwnerBooks = day === next.day + 1 ? next.ownerBooks : {};
      next.ownerBooks = {};
      next.today = {};
      next.day = day;
      // Yesterday's crowds are today's newcomers.
      next.population = populationFor(businesses, next.yesterday);
      for (const b of businesses) {
        if (b.offers.length === 0) continue;
        const fixed = Math.max(0,b.dailyUpkeep - (b.staff ?? 0) * STAFF.wage);
        (next.today[b.objectId] ??= emptyStats()).upkeep += fixed;
        pay(b, b.objectId, -fixed);
      }
    }
    for (const b of businesses) {
      if (!b.operatorId || !b.offers.length || !b.staff) continue;
      const carry = next.wageRemainders!;
      const accrued = (carry[b.operatorId] ?? 0) + b.staff * STAFF.wage;
      const wage = Math.floor(accrued / SLICES_PER_DAY);
      carry[b.operatorId] = accrued % SLICES_PER_DAY;
      if (!wage) continue;
      (next.today[b.objectId] ??= emptyStats()).upkeep += wage;
      pay(b, b.objectId, -wage);
    }
    if (hasCoastalArrivals) next.population = populationFor(businesses,next.yesterday,slice*SLICE_MS);
    fishMarket?.advanceTo(slice * SLICE_MS);
    const result = simulateSlice(seed, slice, next.population, businesses, next.today, meals, markets, stops, next.yesterday, fishMarket, patronage, restMemory, recommendations);
    if (seating) {
      const present = Math.min(MAX_POPULATION, Math.round(next.population * eventFor(seed,day).crowd));
      next.rests = neighborhoodRests(seed,slice,present,seating,homeOf,result.visits);
      for (const rest of next.rests) if (rest.shopId) restMemory[rest.resident] = { shopId:rest.shopId, slice };
    } else delete next.rests;
    delete next.meeting;
    if (squares?.length) {
      const busy = new Set(result.visits.map(v => v.resident));
      for (const rest of next.rests ?? []) busy.add(rest.resident);
      const present = Math.min(MAX_POPULATION, Math.round(next.population * eventFor(seed,day).crowd));
      const meeting = neighborhoodMeeting(seed, slice, present, squares, homeOf, patronage, busy, recommendations);
      if (meeting) {
        next.meeting = meeting;
        if (meeting.shopId) recommendations[meeting.listener] = { shopId: meeting.shopId, slice };
      }
    }
    for (const b of businesses) {
      const s = result.stats[b.objectId];
      if (!s || !b.offers.length) continue;
      const fish = fishMarket ? s.sold[LANDED_FISH] ?? 0 : 0;
      let fishMargin = 0, fees = 0;
      if (fish && fishMarket) {
        fishMarket.sell(b.objectId, fish, (operatorId, operatorName, net, revenue, farmId, units = 0) => {
          // The catch is the farm's: its sale is booked at the farm. The pier only keeps its handling fee.
          pay({ operatorId, operatorName }, farmId ?? b.objectId, net, revenue, 0, farmId && operatorId !== b.operatorId ? units : 0);
          fishMargin += net;
          if (farmId) {
            const source = result.stats[farmId] ??= emptyStats();
            source.sales += units;
            source.revenue += revenue;
            source.costs += revenue - net;
          } else fees += net;
        });
      }
      pay(b, b.objectId, s.revenue - s.costs - fishMargin, s.revenue - fish * FREIGHT.unitPrice, s.visitors, s.sales);
      const account = b.operatorId && next.ownerBooks?.[b.operatorId];
      if (account && s.visitors) {
        const sites = account.sites ??= {};
        const site = sites[b.objectId] ??= { visits:0,offers:[] };
        site.visits += s.visitors;
        site.sales = (site.sales ?? 0) + s.sales;
        for (const [offer, sold] of Object.entries(s.sold)) if (sold && !site.offers.includes(offer)) site.offers.push(offer);
      }
      if (fish) {
        // The pier's own books: what else it sold, and its handling fees. The fish and their cost are the farm's row.
        const catchOffer = b.offers.find(o => o.id === LANDED_FISH);
        s.revenue += fees - fish * (catchOffer?.price ?? FREIGHT.unitPrice);
        s.costs -= fish * (catchOffer?.unitCost ?? 0);
      }
    }
    merge(next.today, result.stats);
    if (result.visits.length) next.recent = [...next.recent, ...result.visits].slice(-RECENT_VISITS);
    for (const v of result.visits) {
      if (!v.stayedHome && openShops.has(v.objectId)) {
        const history = patronage[v.resident] ??= [];
        history.push(v.objectId);
        if (history.length > MEMORY_LENGTH) history.shift();
      }
      if (!v.offer || v.price <= 0) continue;
      const receipts = shopReceipts[v.objectId];
      const operator = operators.get(v.objectId);
      const receipt = operator ? { ...v, operator } : v;
      // Older islands only retained six receipts. A known prior sale must never be called the first.
      if (!firstSales[v.objectId] && !receipts.length) {
        const shop = businesses.find(b => b.objectId === v.objectId);
        if (shop?.openedSlice != null && shop.openedSlice >= firstSalesSince)
          firstSales[v.objectId] = receipt;
      }
      receipts.push(receipt);
      if (receipts.length > 6) receipts.shift();
    }
  }
  // Forget what no longer matters, so the stored state stays small.
  for (const [resident, times] of Object.entries(meals)) {
    for (const n of NEEDS) if (nowSlice - (times[n] ?? nowSlice) >= SATIETY.slices) delete times[n];
    if (!Object.keys(times).length) delete meals[resident];
  }
  for (const [r, stop] of Object.entries(stops)) if (nowSlice - stop.slice >= DISTRICT_RULES.followOnDuration) delete stops[r];
  for (const [resident, rest] of Object.entries(restMemory)) {
    if (nowSlice-rest.slice >= MEMORY_SLICES || !openShops.has(rest.shopId)) delete restMemory[Number(resident)];
  }
  next.restMemory = restMemory;
  for (const [id, tip] of Object.entries(recommendations)) {
    if (nowSlice-tip.slice >= TIP_SLICES || !openShops.has(tip.shopId)) delete recommendations[Number(id)];
  }
  next.recommendations = recommendations;
  next.lastSlice = nowSlice;
  return { state: next, payouts, slicesRun: nowSlice - from + 1 };
};

export const netOf = (s: BizStats | undefined): number => (s ? s.revenue - s.costs - s.upkeep : 0);

/**
 * Gives books kept before places had their own money (see EcoState.placeBooks) a figure for each place: whoever runs
 * it now is credited with the place's day so far, and other operators' entries start at nothing.
 */
const placeBooksFrom = (books: OwnerBooks, stats: Record<string, BizStats>, businesses: readonly SimBusiness[]): void => {
  for (const account of Object.values(books)) for (const site of Object.values(account.sites ?? {})) {
    site.net ??= 0;
    site.revenue ??= 0;
    site.sales ??= 0;
  }
  for (const b of businesses) {
    const s = stats[b.objectId];
    const account = b.operatorId ? books[b.operatorId] : undefined;
    if (!s || !account) continue;
    const sites = account.sites ??= {};
    const site = sites[b.objectId] ??= { visits: s.visitors, offers: Object.keys(s.sold).filter(offer => s.sold[offer] > 0) };
    site.net = netOf(s);
    site.revenue = s.revenue;
    site.sales = s.sales;
  }
};

/** Bootstrap a pre-transfer ledger from the operators still owning its entries. */
export const ownerBooksFor = (today: Record<string, BizStats>, businesses: readonly SimBusiness[]): OwnerBooks => {
  const owners: OwnerBooks = {};
  for (const b of businesses) {
    if (!b.operatorId || !today[b.objectId]) continue;
    const account = owners[b.operatorId] ??= { name: b.operatorName ?? 'someone', net: 0, revenue: 0 };
    account.net += netOf(today[b.objectId]);
    account.revenue += today[b.objectId].revenue;
  }
  return owners;
};

