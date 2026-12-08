import { createRng } from '../core/rng';

export const SPECIES = ['Sea trout', 'Atlantic mackerel', 'Sea bass'] as const;
/** `user` is who landed it (records from before it was kept have only the name). */
export type FishingRecord = { name: string; species: string; cm: number; user?: string };
export type CastPlan = ReturnType<typeof planCast>;
export function planCast(seed: string) {
  const random = createRng(seed);
  const species = random.int(0, SPECIES.length - 1);
  const cm = random.int([24, 19, 27][species], [58, 43, 74][species]);
  // Times count from the moment the fish reaches the float. It mouths the bait a few
  // quick times (one to five contacts in all) and takes it within about 1–3.5 s.
  const count = random.int(1, 5);
  const nibbles: number[] = [];
  let bite = random.range(0.7, 1.2);
  for (let i = 1; i < count; i++) {
    nibbles.push(bite);
    bite += random.range(0.42, 0.62);
  }
  return { species, cm, nibbles, bite, window: random.range(1.0, 1.35) };
}
export function hooked(plan: CastPlan, time: number): boolean {
  return time >= plan.bite && time <= plan.bite + plan.window;
}

export type CatchJournal = Partial<Record<(typeof SPECIES)[number], { count: number; best: number }>>;
export const pearlFloatEarned = (book: CatchJournal) => SPECIES.every((name) => (book[name]?.count ?? 0) > 0);
export type CatchAward = { discovery: boolean; personalBest: boolean; champion: boolean; pearl: boolean };
export const FISHING_LAUNCH = 'offshore-launch';
export type ShoreAngler = { name: string; seat: string; berth?: number };
export type PierRecords = {
  record: FishingRecord | null;
  champion: FishingRecord | null;
  journal: CatchJournal | null;
};
