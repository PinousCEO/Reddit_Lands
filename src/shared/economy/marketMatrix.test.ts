import { describe, expect, it } from 'vitest';
import { OFFER_KINDS, OFFER_RULES, type OfferKind } from '../validation/business';
import { competitionOf, localMarkets } from './district';
import { advance, newEcoState, SLICES_PER_DAY, type SimBusiness } from './sim';

const home = [{ x: 3, z: 4, weight: 1 }];
function shop(id: string, kind: OfferKind, walk: number): SimBusiness {
  const rule = OFFER_RULES[kind];
  return {
    objectId: id, name: id, operatorId: id, operatorName: id, x: id === 'A' ? 4 : 6, z: 4,
    attraction: 30, quality: 0.7, dailyUpkeep: 0, origins: home,
    environment: { scenery: 0, affinities: {}, access: 1, travel: [walk] },
    offers: [{ id: kind, name: kind, mode: rule.mode, satisfies: rule.satisfies, price: 6, priceRange: [6, 14], unitCost: 2, dailyLimit: 12 }],
  };
}

describe('commercial demand across the licensed offer catalog', () => {
  it('releases demand when a nearby substitute sells out or cannot be reached, across every pair of offer families', () => {
    const samePurpose: OfferKind[][] = [
      ['meal', 'dessert', 'grocery'], ['drink', 'beverage'], ['goods'], ['lodging'], ['exhibition'],
      ['aquarium', 'show', 'play', 'animal_experience', 'sightseeing'],
    ];
    expect(samePurpose.flat().sort()).toEqual([...OFFER_KINDS].sort());
    for (const first of OFFER_KINDS) {
      for (const second of OFFER_KINDS) {
        const a = shop('A', first, 1);
        const b = shop('B', second, 2);
        const [market] = localMarkets([a, b], null);
        const comparable = samePurpose.some(group => group.includes(first) && group.includes(second));
        expect(competitionOf(market.offers[0], {}) > 0, first + ' / ' + second).toBe(comparable);
        const soldOut = { B: { sales: 12, revenue: 72, visitors: 12, costs: 24, upkeep: 0, sold: { [second]: 12 } } };
        expect(competitionOf(market.offers[0], soldOut)).toBe(0);
        const [isolated] = localMarkets([a, shop('B', second, -1)], soldOut);
        expect(competitionOf(isolated.offers[0], {})).toBe(0);
        expect(isolated.districtVisits).toBe(0);
      }
    }
  });

  it.each(OFFER_KINDS)('%s sales respect daily supply, gross receipts and walking access', kind => {
    const shops = [shop('A', kind, 1), shop('B', kind, -1)];
    const { state } = advance(newEcoState(0), 99, shops, SLICES_PER_DAY - 1);
    expect(state.today.A.sales).toBe(12);
    expect(state.today.A.revenue).toBe(72);
    expect(state.today.A.costs).toBe(24);
    expect(state.today.B?.visitors ?? 0).toBe(0);
  });
});
