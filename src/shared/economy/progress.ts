import type { EconomyDTO } from '../api/contracts';
import { hash2 } from '../core/rng';
import { eventFor } from './sim';
import { SHOP_GRADES } from './grades';

/**
 * What a player and an island work towards.
 *
 * The island grows: as its head count passes each mark it becomes a village, a town, a city. That is everybody's
 * doing, so everybody who ran a place there when it happened gets a founders' grant.
 *
 * Every island day the residents also ask three things of each owner (today's requests). They are the same three
 * for everybody on the island, measured against each owner's own yesterday, and paid in Coins when met.
 *
 * Nothing here touches prices, visitors or income: it only reads the settled books.
 */
export type IslandLevelId = 'hamlet' | 'village' | 'town' | 'harbor' | 'city' | 'capital';
export type IslandLevel = { id: IslandLevelId; /** Residents the island must have had. */ residents: number; /** Coins for each owner who was there. */ grant: number };

export const ISLAND_LEVELS: readonly IslandLevel[] = [
  { id: 'hamlet', residents: 0, grant: 0 },
  { id: 'village', residents: 50, grant: 300 },
  { id: 'town', residents: 80, grant: 500 },
  { id: 'harbor', residents: 120, grant: 800 },
  { id: 'city', residents: 170, grant: 1200 },
  { id: 'capital', residents: 240, grant: 2000 },
];

/** The level an island with this many residents has reached (an index into ISLAND_LEVELS). */
export const levelFor = (residents: number): number => {
  let level = 0;
  ISLAND_LEVELS.forEach((step, i) => {
    if (residents >= step.residents) level = i;
  });
  return level;
};

export type RequestKind = 'build' | 'visitors' | 'sales' | 'profit' | 'busiest' | 'variety';
/** Requests about the day's trade. Two of them are asked each day, next to the day's building request. */
export const TRADE_REQUESTS: readonly Exclude<RequestKind, 'build'>[] = ['visitors', 'sales', 'profit', 'busiest', 'variety'];
export const REQUEST_KINDS: readonly RequestKind[] = ['build', ...TRADE_REQUESTS];

export const REQUESTS = {
  /** Coins for meeting a request on a hamlet; a larger island pays more. */
  reward: { build: 100, visitors: 150, sales: 150, profit: 200, busiest: 150, variety: 150 },
  /** Coins for meeting all three. */
  bonus: 250,
  /** Each island level adds this share to every reward. */
  perLevel: 0.2,
  /** A request asks for this much of what the owner did yesterday, corrected for the kind of day. */
  growth: 1.1,
  /** What is asked of somebody with no yesterday. */
  floor: { build: 1, visitors: 40, sales: 15, profit: 100, busiest: 30, variety: 2 },
  /** Targets are round numbers. */
  step: { build: 1, visitors: 10, sales: 5, profit: 50, busiest: 10, variety: 1 },
  /** The most different things a variety request asks for. */
  varietyMost: 4,
} as const;

/**
 * What is asked in place of a variety request somebody cannot meet: guests or sales, which any open place grows from its
 * own yesterday. (Not profit: its floor of 100 can be more than a lone cola machine clears in a day.)
 */
const SUBSTITUTE_REQUESTS: readonly RequestKind[] = ['visitors', 'sales'];

/**
 * Today's three requests. The same for everybody on the island, fixed by its seed, so they can be compared, with one
 * exception: nobody is asked for something they cannot do. Somebody whose places sell fewer than two different things
 * (one vending machine, a fish farm) cannot sell more kinds today, so they are asked for visitors or sales instead.
 */
export const requestKindsFor = (seed: number, day: number, offers: number = REQUESTS.floor.variety): RequestKind[] => {
  const pool = [...TRADE_REQUESTS];
  const take = (salt: number): RequestKind => pool.splice(Math.min(pool.length - 1, Math.floor(hash2(day, salt, seed + 71) * pool.length)), 1)[0];
  const kinds: RequestKind[] = ['build', take(1), take(2)];
  const variety = kinds.indexOf('variety');
  if (variety < 0 || offers >= REQUESTS.floor.variety) return kinds;
  const instead = SUBSTITUTE_REQUESTS.filter(kind => !kinds.includes(kind));
  kinds[variety] = instead[Math.floor(hash2(day, 3, seed + 71) * instead.length)];
  return kinds;
};

/** What an owner's places did in a day, in the terms requests are asked in. */
export type OwnerDay = {
  /** Visits to all their open places. */
  visitors: number;
  sales: number;
  /** Income less costs. */
  profit: number;
  /** Visits to their busiest place. */
  busiest: number;
  /** Different things sold at least once. */
  variety: number;
  /** Things added to the island. */
  build: number;
};

/** An owner's day so far and their yesterday (null when they had no open place then), from the island's books. */
export const ownerDays = (economy: EconomyDTO, userId: string, builtToday: boolean): { today: OwnerDay; yesterday: OwnerDay | null; offers: number } => {
  const mine = economy.places.filter(p => p.operatorId === userId && p.licensed);
  const net = economy.ownerNet[userId];
  const empty = economy.attributedActivity && !net ? 0 : undefined;
  const today: OwnerDay = {
    visitors: net?.visitorsToday ?? empty ?? mine.reduce((sum, p) => sum + p.visitorsToday, 0),
    sales: net?.salesToday ?? empty ?? mine.reduce((sum, p) => sum + p.salesToday, 0),
    profit: net?.today ?? 0,
    busiest: net?.busiest ?? empty ?? mine.reduce((most, p) => Math.max(most, p.visitorsToday), 0),
    variety: net?.variety ?? empty ?? mine.reduce((sum, p) => sum + p.offers.filter(o => o.soldToday > 0).length, 0),
    build: builtToday ? 1 : 0,
  };
  const visitors = net?.visitorsYesterday ?? mine.reduce((sum, p) => sum + (p.visitorsYesterday ?? 0), 0);
  const yesterday: OwnerDay | null = net && net.yesterday !== null && (visitors > 0 || (net.salesYesterday ?? 0) > 0) ? {
    visitors,
    sales: net.salesYesterday ?? mine.reduce((sum, p) => sum + (p.salesYesterday ?? 0), 0),
    profit: net.yesterday,
    busiest: net.busiestYesterday ?? mine.reduce((most, p) => Math.max(most, p.visitorsYesterday ?? 0), 0),
    variety: 0,
    build: 0,
  } : null;
  return { today, yesterday, offers: mine.reduce((sum, p) => sum + p.offers.length, 0) };
};

/** How much busier today is than yesterday was, from the island's calendar alone (rain after a festival is quiet). */
export const dayFactor = (seed: number, day: number): number => {
  const today = eventFor(seed, day), before = eventFor(seed, day - 1);
  return (today.outings * today.crowd) / (before.outings * before.crowd);
};

/** What a request asks for today: a little more than yesterday on a like day, and never less than the floor. */
export const requestTarget = (kind: RequestKind, yesterday: OwnerDay | null, factor: number, offers: number): number => {
  if (kind === 'build') return 1;
  // Different things on the menu: all of them, up to four. It is only asked of somebody who sells at least two
  // (see requestKindsFor), so it is never more than they have.
  if (kind === 'variety') return Math.max(REQUESTS.floor.variety, Math.min(REQUESTS.varietyMost, offers));
  const step = REQUESTS.step[kind];
  const asked = yesterday ? Math.ceil((yesterday[kind] * factor * REQUESTS.growth) / step) * step : 0;
  return Math.max(REQUESTS.floor[kind], asked);
};

export const requestReward = (kind: RequestKind, level: number): number =>
  Math.round((REQUESTS.reward[kind] * (1 + REQUESTS.perLevel * level)) / 10) * 10;
export const bonusReward = (level: number): number => Math.round((REQUESTS.bonus * (1 + REQUESTS.perLevel * level)) / 10) * 10;

/**
 * Tips. Guests leave a little on top of what they pay, in a jar on the counter. The jar does not empty itself:
 * its owner has to come by and collect it, and a full jar takes no more. So a shop is worth visiting, not only owning.
 * Tips come from the shop's real sales of today and yesterday; older ones are gone.
 */
export const TIPS = {
  /** Share of a shop's takings that guests leave as tips. */
  share: 0.1,
  /** Coins a jar holds. */
  jar: 120,
} as const;

/** What has already been taken out of a shop's jar: from today's tips and from yesterday's. */
export type TipRecord = { day: number; today: number; yesterday: number };

export const tipsOn = (revenue: number): number => Math.floor(Math.max(0, revenue) * TIPS.share);

/** The record as it stands on this island day: today's takings become yesterday's at midnight, older ones lapse. */
export const rollTips = (record: TipRecord | null, day: number): TipRecord =>
  !record || record.day > day || record.day < day - 1 ? { day, today: 0, yesterday: 0 }
    : record.day === day ? record : { day, today: 0, yesterday: record.today };

/** What the jar of a shop with this many stars holds. */
export const tipJarSize = (grade = 1): number => TIPS.jar + SHOP_GRADES.tipJar * Math.max(0, grade - 1);

/** Coins waiting in the jar. */
export const tipJar = (record: TipRecord, revenueToday: number, revenueYesterday: number, grade = 1): number =>
  Math.min(tipJarSize(grade), Math.max(0, tipsOn(revenueToday) - record.today) + Math.max(0, tipsOn(revenueYesterday) - record.yesterday));

/** The record after the jar was emptied: everything left so far counts as taken, also what did not fit. */
export const emptiedTips = (day: number, revenueToday: number, revenueYesterday: number): TipRecord =>
  ({ day, today: tipsOn(revenueToday), yesterday: tipsOn(revenueYesterday) });

/**
 * A shop that changes hands: its jar fills from what its operator took in since taking it over (the place's money is
 * the operator's, see EcoState.placeBooks), so tips left before a sale never pass to the buyer. A seller who did not
 * empty the jar before selling leaves those tips behind. What each operator took out is kept apart, so buying a shop
 * back the same day does not pay its earlier tips twice.
 */
export type TipLedger = { day: number; by: Record<string, { today: number; yesterday: number }> };

const tipLedgerOf = (raw: unknown, operatorId: string): TipLedger | null => {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as { day?: unknown; today?: unknown; yesterday?: unknown; by?: unknown };
  if (typeof v.day !== 'number' || !Number.isSafeInteger(v.day)) return null;
  if (v.by && typeof v.by === 'object') {
    const by: TipLedger['by'] = {};
    for (const [id, r] of Object.entries(v.by as Record<string, { today?: unknown; yesterday?: unknown }>)) {
      if (r && Number.isFinite(r.today) && Number.isFinite(r.yesterday)) by[id] = { today: Number(r.today), yesterday: Number(r.yesterday) };
    }
    return { day: v.day, by };
  }
  // Kept before receipts were per operator: it is taken to be the current operator's.
  return Number.isFinite(v.today) && Number.isFinite(v.yesterday) ? { day: v.day, by: { [operatorId]: { today: Number(v.today), yesterday: Number(v.yesterday) } } } : null;
};

/** What this operator has already taken out of the jar, as it stands on this island day. */
export const tipRecordFor = (raw: unknown, operatorId: string, day: number): TipRecord => {
  const ledger = tipLedgerOf(raw, operatorId);
  const mine = ledger?.by[operatorId];
  return rollTips(ledger && mine ? { day: ledger.day, ...mine } : null, day);
};

/** The receipts after this operator emptied the jar. Other operators' receipts are kept while they still count. */
export const emptiedTipLedger = (raw: unknown, operatorId: string, day: number, revenueToday: number, revenueYesterday: number): TipLedger => {
  const ledger = tipLedgerOf(raw, operatorId);
  const by: TipLedger['by'] = {};
  for (const [id, receipt] of Object.entries(ledger?.by ?? {})) {
    const rolled = rollTips({ day: ledger!.day, ...receipt }, day);
    if (rolled.today || rolled.yesterday) by[id] = { today: rolled.today, yesterday: rolled.yesterday };
  }
  const after = emptiedTips(day, revenueToday, revenueYesterday);
  by[operatorId] = { today: after.today, yesterday: after.yesterday };
  return { day, by };
};
