import type { Need } from '../model/models';

// Four equal six-hour periods on the island clock. Each need averages one per day.
const dayparts: ReadonlyArray<Partial<Record<Need, number>>> = [
  { rest: 1.65, hunger: 0.65, thirst: 0.75, social: 0.8, culture: 0.75, nature: 0.7 },
  { rest: 0.7, hunger: 1.15, thirst: 1.25, social: 0.85, culture: 1, nature: 1.2 },
  { rest: 0.65, hunger: 1.15, thirst: 1.1, social: 1, culture: 1.25, nature: 1.25 },
  { rest: 1, hunger: 1.05, thirst: 0.9, social: 1.35, culture: 1, nature: 0.85 },
];

export const ENVIRONMENT_RULES = {
  dayparts,
  residentsPerHomeWeight: { cottage: 1, townhouse: 3 },
  shoreRadius: 4, greeneryRadius: 5, waterAmenityWeight: 3, fullWaterView: 12, fullGreeneryView: 6,
  streetAccess: 1.08, footpathAccess: 0.98,
  sceneryByNeed: { rest: 0.36, nature: 0.48, thirst: 0.18, social: 0.28, art: 0.14, adventure: 0.22, hunger: 0.09 },
};
