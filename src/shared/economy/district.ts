import type { Rect } from '../world/editor';
import { hash2 } from '../core/rng';
import type { ResidentialOrigin, ShopEnvironment } from './environment';
import type { BizStats, SimBusiness, SimOffer } from './sim';
import { NEEDS, type Need } from '../model/models';

import { DISTRICT_RULES } from './districtRules';
export { DISTRICT_RULES } from './districtRules';

type Position = { x: number; z: number; environment?: Pick<ShopEnvironment, 'walkTo' | 'doors'> };
export type DistrictPlace = Position & { attraction: number; licensed: boolean; landmark: boolean; visits: number };

export const proximity = (a: Position, b: Position): number => {
  const direct = Math.hypot(a.x - b.x, a.z - b.z);
  if (direct >= DISTRICT_RULES.radius) return 0;
  const walk = a.environment?.walkTo?.(b.x, b.z, b.environment?.doors)
    ?? b.environment?.walkTo?.(a.x, a.z, a.environment?.doors) ?? direct;
  return Math.max(0, 1 - Math.max(walk, direct) / DISTRICT_RULES.radius);
};

export const structuralDraw = (p: Pick<DistrictPlace, 'attraction' | 'licensed' | 'landmark'>): number =>
  (p.attraction / 100) * DISTRICT_RULES.attractionDraw + (p.licensed ? DISTRICT_RULES.shopDraw : 0) + (p.landmark ? DISTRICT_RULES.landmarkDraw : 0);

export const trafficDraw = (visits: number): number =>
  DISTRICT_RULES.maxTrafficDraw * visits / (DISTRICT_RULES.visitsAtHalfDraw + visits);

/** Appraise each tile so splitting a parcel never creates a more valuable plot. Starter grants are applied separately. */
export const appraiseLandTiles = (rect: Rect, places: readonly DistrictPlace[], basePerTile: number): number[] => {
  const values: number[] = [];
  for (let z = rect.y0; z < rect.y0 + rect.d; z++) {
    for (let x = rect.x0; x < rect.x0 + rect.w; x++) {
      const center = { x: x + 0.5, z: z + 0.5 };
      let structural = 0;
      let visits = 0;
      for (const p of places) {
        const share = proximity(center, p);
        structural += share * structuralDraw(p);
        visits += share * p.visits;
      }
      // Completed trade and destinations each raise the appraisal; neither can grow without bound.
      const premium = DISTRICT_RULES.maxLandPremium * (Math.min(DISTRICT_RULES.maxStructuralDraw, structural) + trafficDraw(visits)) /
        (DISTRICT_RULES.maxStructuralDraw + DISTRICT_RULES.maxTrafficDraw);
      values.push(Math.round(basePerTile * (1 + premium)));
    }
  }
  return values;
};

export const appraiseLand = (rect: Rect, places: readonly DistrictPlace[], basePerTile: number): number =>
  appraiseLandTiles(rect, places, basePerTile).reduce((sum, value) => sum + value, 0);

export const mainNeed = (needs: Partial<Record<Need, number>>): Need | undefined => {
  let top: Need | undefined;
  for (const key of Object.keys(needs) as Need[]) if ((needs[key] ?? 0) > (top ? needs[top] ?? 0 : 0)) top = key;
  return top;
};

const sharesCustomers = (a: SimBusiness, b: SimBusiness): boolean =>
  !a.environment || !b.environment || a.environment.travel.some((steps, i) => steps >= 0 && (b.environment?.travel[i] ?? -1) >= 0);

const sourceDraw = (b: SimBusiness): number => structuralDraw({ attraction: b.attraction, licensed: b.offers.length > 0, landmark: b.landmark ?? false });

/** Destinations which share a walking catchment draw visitors to the area. */
export const neighborhoodOf = (b: SimBusiness, all: readonly SimBusiness[]) => {
  const nearby = all.filter(o => o.objectId !== b.objectId && sharesCustomers(o, b))
    .map(o => ({ name: o.label ?? o.name, draw: proximity(b, o) * sourceDraw(o) }))
    .filter(o => o.draw > 0).sort((a, c) => c.draw - a.draw);
  return {
    points: Math.round(100 * Math.min(DISTRICT_RULES.maxStructuralDraw, nearby.reduce((sum, o) => sum + o.draw, 0))),
    from: nearby.slice(0, 3).map(o => ({ name: o.name, points: Math.round(100 * o.draw) })).filter(o => o.points > 0),
  };
};

type Rival = { business: SimBusiness; offers: { offer: SimOffer; overlap: number }[]; weight: number };

const overlapOf = (a: SimOffer, b: SimOffer): number => {
  let shared = 0;
  let total = 0;
  for (const need of NEEDS) {
    const left = a.satisfies[need] ?? 0;
    const right = b.satisfies[need] ?? 0;
    shared += Math.min(left, right);
    total += Math.max(left, right);
  }
  return total ? 0.75 + 0.25 * shared / total : 0;
};
/** Typical next errands. Weights describe interest in another need per adjacent outlet. */
const FOLLOW_ON: Partial<Record<Need, Partial<Record<Need, number>>>> = DISTRICT_RULES.nextErrands;

type OfferMarket = { need: Need | undefined; affinity: number; complementary: number; rivals: Rival[] };

/** Precompute geography once per layout/day. A closed day's foot traffic gives poll-independent decisions. */
export const localMarkets = (businesses: readonly SimBusiness[], previous: Record<string, BizStats> | null) =>
  businesses.map(b => {
    const neighborhood = neighborhoodOf(b, businesses);
    const nearby = businesses.filter(o => o.objectId !== b.objectId && sharesCustomers(o, b))
      .map(business => ({ business, share: proximity(b, business) })).filter(o => o.share > 0);
    const districtVisits = Math.round(nearby.reduce((sum, o) => sum + o.share * (previous?.[o.business.objectId]?.visitors ?? 0), 0));
    const offers = b.offers.map(offer => {
      const need = mainNeed(offer.satisfies);
      let affinity = 0;
      let total = 0;
      for (const n of NEEDS) {
        const strength = offer.satisfies[n] ?? 0;
        total += strength;
        affinity += strength * (b.environment?.affinities[n] ?? 0);
      }
      const rivals = nearby.map(({ business, share }) => ({
        business, offers: business.offers.filter(other => need && mainNeed(other.satisfies) === need).map(other => ({ offer: other, overlap: overlapOf(offer, other) })),
        // Larger premises can absorb more of the local demand for a shared need.
        weight: DISTRICT_RULES.sameNeedPenalty * share * Math.min(3, Math.sqrt((business.lotArea ?? 1) / (b.lotArea ?? 1))),
      })).filter(o => o.offers.length > 0);
      const complementary = nearby.reduce((sum, { business, share }) => {
        let strongest = 0;
        for (const o of business.offers) {
          const source = mainNeed(o.satisfies);
          if (source && need) strongest = Math.max(strongest, FOLLOW_ON[source]?.[need] ?? 0);
        }
        return sum + share * strongest;
      }, 0);
      return { need, affinity: total ? affinity / total : 0, complementary: Math.min(DISTRICT_RULES.complementaryCap, complementary), rivals };
    });
    return { neighborhood, nearby: new Map(nearby.map(p => [p.business.objectId, p.share])), boost: neighborhood.points / 100 + trafficDraw(districtVisits), districtVisits, offers };
  });

/** Yesterday fades during the current trading day as newly recorded trips arrive. */
export const currentTraffic = (market: ReturnType<typeof localMarkets>[number], today: Record<string, BizStats>, elapsed: number): number => {
  let visits = market.districtVisits * (1 - elapsed);
  for (const [id, share] of market.nearby) visits += share * (today[id]?.visitors ?? 0);
  return Math.round(visits);
};

/** Each competing outlet counts once regardless of menu length. Sold-out outlets release the demand. */
export const competitionOf = (market: OfferMarket, today: Record<string, BizStats>, slice: Record<string, BizStats> = {}, origin?: number): number => {
  let penalty = 0;
  let strongest = 0;
  for (const rival of market.rivals) {
    if (origin !== undefined && rival.business.environment && (rival.business.environment.travel[origin] ?? -1) < 0) continue;
    const id = rival.business.objectId;
    let overlap = 0;
    for (const candidate of rival.offers) {
      const o = candidate.offer;
      if ((today[id]?.sold[o.id] ?? 0) + (slice[id]?.sold[o.id] ?? 0) < o.dailyLimit) overlap = Math.max(overlap, candidate.overlap);
    }
    const weight = rival.weight * overlap;
    penalty += weight;
    strongest = Math.max(strongest, weight);
  }
  return Math.min(Math.max(DISTRICT_RULES.maxCompetition, strongest), penalty);
};

export const originOf = (origins: readonly ResidentialOrigin[], seed: number, resident: number): number => {
  let roll = hash2(resident, 155, seed) * origins.reduce((sum, home) => sum + home.weight, 0);
  for (let i = 0; i < origins.length; i++) {
    roll -= origins[i].weight;
    if (roll < 0) return i;
  }
  return origins.length - 1;
};

