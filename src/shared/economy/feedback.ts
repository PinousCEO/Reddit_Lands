import { DISTRICT_RULES } from './districtRules';

/** A recorded observation from the resident's shopping decision. */
export const VISIT_REASONS = ['price', 'budget', 'soldOut', 'satisfied', 'otherNeed', 'substitute', 'scenery', 'value', 'service', 'recommendation', 'bought'] as const;
export type VisitReason = typeof VISIT_REASONS[number];
export type FeedbackCounts = Partial<Record<VisitReason, number>>;

/** Local information from actual satisfied and disappointed customers. Sparse samples have little influence. */
export const wordOfMouth = (today: FeedbackCounts | undefined, yesterday: FeedbackCounts | undefined, elapsed: number): number => {
  let positive = 0;
  let negative = 0;
  for (const r of ['value', 'service', 'scenery', 'price', 'soldOut'] as const) {
    const count = (today?.[r] ?? 0) + (yesterday?.[r] ?? 0) * (1 - elapsed);
    if (r === 'price' || r === 'soldOut') negative += count;
    else positive += count;
  }
  return DISTRICT_RULES.maximumReputation * (positive - negative) / (DISTRICT_RULES.reputationPrior + positive + negative);
};

export const feedbackHint = (reason: VisitReason): string => ({
  price: 'Customers passed on a price they felt was high.',
  budget: 'Some customers could not afford an item.',
  soldOut: 'Customers found an item sold out. Review its daily capacity.',
  satisfied: 'Recent customers had already met this need.',
  otherNeed: 'Some visitors were looking for something else.',
  substitute: 'Customers chose another nearby seller for the same need.',
  scenery: 'Customers enjoyed the surroundings.',
  value: 'Customers liked the price.',
  service: 'Customers spoke well of the service.',
  recommendation: 'Recommendations helped bring customers here.',
  bought: 'Visitors bought something here.',
})[reason];
