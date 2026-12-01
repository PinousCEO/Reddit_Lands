/**
 * Core data models. This file is the single source of truth for the shape of
 * persisted game state. ARCHITECTURE.md documents scope, storage keys and who
 * may mutate each model; keep the two in sync.
 *
 * Scopes
 *   C = Community scope  (one subreddit / one Devvit Redis installation)
 *   P = Post scope       (one island)
 *   U = User scope       (one Reddit account, within the community)
 *
 * Rules that hold for every model:
 *   - `v` is the schema version of the record; migrations switch on it.
 *   - All money is integer Coins. No floats ever reach a Wallet.
 *   - Clients never write these directly; every mutation is a server action.
 */

import type { Blueprint, BlueprintMetrics } from '../assets/blueprint';
import type { EncodedGrid, TerrainType } from '../world/terrain';

// ---------------------------------------------------------------- identifiers

export type PostId = string; // Reddit t3_*
export type UserId = string; // Reddit t2_*
export type IslandId = PostId;
export type PlotId = string; // `${islandId}:${userId}:${n}`
export type ObjectId = string;
export type AssetId = string; // 'builtin:*' | 'gen:*'
export type BusinessId = string;
export type ResidentId = string;
export type TxId = string; // unique, idempotency key for every money movement
export type ListingId = string;
export type AuctionId = string;
export type JobId = string;
export type Coins = number;
export type EpochMs = number;
/** Simulation day index since the community epoch (UTC days). */
export type SimDay = number;

// ---------------------------------------------------------------------- needs

export const NEEDS = [
  'hunger',
  'thirst',
  'rest',
  'fun',
  'health',
  'knowledge',
  'culture',
  'luxury',
  'adventure',
  'social',
  'art',
  'nature',
] as const;
export type Need = (typeof NEEDS)[number];
/** 0 = fully satisfied, 1 = urgent. */
export type ResidentNeeds = Record<Need, number>;

export const ARCHETYPES = [
  'foodie',
  'tourist',
  'art_lover',
  'adventurer',
  'thrifty',
  'wealthy',
  'family',
  'nature_lover',
  'culture_lover',
] as const;
export type Archetype = (typeof ARCHETYPES)[number];

// ------------------------------------------------------------------ world (C)

/** [C] key `world:meta`. Mutated only by the simulation tick. */
export type CommunityWorld = {
  v: 1;
  subreddit: string;
  createdAt: EpochMs;
  rulesVersion: number;
  population: number;
  populationCap: number;
  islandCount: number;
  playerCount: number;
  /** Total Coins in player wallets + treasuries (for inflation control). */
  moneySupply: Coins;
  lastTick: SimulationTick;
  /** Rolling share of each archetype in the population; drifts with the economy. */
  archetypeMix: Record<Archetype, number>;
};

/** [C] key `world:tick`. Guards against processing a time slice twice. */
export type SimulationTick = {
  v: 1;
  /** Monotonic tick number; a tick is processed iff it equals lastSeq + 1. */
  seq: number;
  day: SimDay;
  /** Slice within the day (the day is settled in several slices). */
  slice: number;
  processedAt: EpochMs;
};

// ----------------------------------------------------------------- island (P)

/** [P] key `island:{postId}:state`. Mutated by plot merge and owner actions. */
export type Island = {
  v: 1;
  id: IslandId;
  name: string;
  seed: number;
  ownerId: UserId | null;
  createdAt: EpochMs;
  revision: number;
  grid: EncodedGrid;
  plots: PlotId[];
  /** Derived each settlement from what was actually bought here. */
  identity: { topNeeds: Need[]; fame: number; visitorsToday: number };
};

export type TerrainTile = { x: number; y: number; type: TerrainType };

/** [P] key `island:{postId}:treasury`. Separate from every personal wallet. */
export type IslandTreasury = {
  v: 1;
  islandId: IslandId;
  balance: Coins;
  /** Share of each sale routed here, in basis points; capped by the rules. */
  feeBps: number;
};

export type PlotStatus = 'draft' | 'previewing' | 'merged';

/** [P] key `plot:{plotId}`. Owner may edit while draft; merged plots change by server action only. */
export type Plot = {
  v: 1;
  id: PlotId;
  islandId: IslandId;
  ownerId: UserId;
  status: PlotStatus;
  size: [number, number];
  /** Local terrain while drafting. */
  grid: EncodedGrid;
  objects: ObjectInstance[];
  /** Set at merge: where the plot landed on the island and how it was turned. */
  placement: { x: number; y: number; quarterTurns: 0 | 1 | 2 | 3; score: number } | null;
  investedCoins: Coins;
  updatedAt: EpochMs;
};

/** A placed asset. Coordinates are tile-space within the plot (or island once merged). */
export type ObjectInstance = {
  id: ObjectId;
  assetId: AssetId;
  x: number;
  z: number;
  rot: number;
  scale: number;
  /** Original-ownership objects are unique; licensed copies are not. */
  ownershipId: string | null;
};

/** An ObjectInstance whose asset is a blueprint building, with measured facts. */
export type Building = {
  objectId: ObjectId;
  plotId: PlotId;
  assetId: AssetId;
  metrics: BlueprintMetrics;
  facilities: Facility[];
};

/**
 * A functional module bought and registered inside a building (rooms, tanks,
 * ovens, counters...). Economic capability comes from facilities + measured
 * size, never from how grand the model looks.
 */
export type Facility = {
  id: string;
  kind: string; // e.g. 'kitchen', 'seating', 'guest_room', 'fish_tank', 'retail_counter', 'stage'
  count: number;
  /** Floor area each unit consumes, tiles². Sum must fit the building. */
  areaEach: number;
  costEach: Coins;
};

// ------------------------------------------------------------------ assets (C)

export type AssetSource = 'builtin' | 'generated' | 'handmade';

/** [C] key `asset:{assetId}`. Immutable once Completed. */
export type Asset = {
  v: 1;
  id: AssetId;
  name: string;
  source: AssetSource;
  creatorId: UserId | null;
  category: 'building' | 'nature' | 'decor' | 'landmark' | 'infrastructure';
  footprint: [number, number];
  blueprint: Blueprint | null;
  /** Content hash of the blueprint; drives similarity / diminishing returns. */
  fingerprint: string;
  baseCost: Coins;
  createdAt: EpochMs;
  /** Moderation state: hidden assets cannot be listed or newly placed. */
  status: 'active' | 'hidden';
};

/** [C] hash `ownership:{userId}` field ownershipId. */
export type AssetOwnership = {
  id: string;
  assetId: AssetId;
  ownerId: UserId;
  kind: 'original' | 'license';
  /** Remaining placements for a license; null = unlimited (built-ins). */
  uses: number | null;
  acquiredTx: TxId | null;
};

export type JobStatus = 'queued' | 'generating' | 'processing' | 'validating' | 'completed' | 'failed' | 'cancelled';

/** [U] key `job:{jobId}`, index zset `jobs:{userId}`. Survives app restarts. */
export type AssetGenerationJob = {
  v: 1;
  id: JobId;
  userId: UserId;
  /** Hash of (userId, normalized prompt) to reject duplicate submissions. */
  dedupeKey: string;
  prompt: string;
  status: JobStatus;
  provider: string;
  attempts: number;
  /** Credits/Coins held for this job; released on failure or cancel. */
  hold: { amount: Coins; txId: TxId } | null;
  resultAssetId: AssetId | null;
  autoList: { price: Coins } | null;
  error: string | null;
  createdAt: EpochMs;
  updatedAt: EpochMs;
};

// --------------------------------------------------------------- business (P)

export type LicenseStatus = 'approved' | 'conditional' | 'rejected' | 'stale';

/** [P] key `business:{businessId}`. Created only by the Business Compiler. */
export type Business = {
  v: 1;
  id: BusinessId;
  islandId: IslandId;
  plotId: PlotId;
  ownerId: UserId;
  buildingObjectId: ObjectId;
  name: string;
  /** Free-form label from the LLM ("cat cafe"); never used by the economy. */
  typeLabel: string;
  license: BusinessLicense;
  offers: (Product | Service)[];
  /** 0..1, earned from real visits and satisfaction. */
  reputation: number;
  fame: number;
  openedDay: SimDay;
};

export type BusinessLicense = {
  status: LicenseStatus;
  reportId: string;
  capacity: number;
  dailyUpkeep: Coins;
  /** Hash of everything the decision depended on; a mismatch marks it stale. */
  inputHash: string;
  rulesVersion: number;
  issuedAt: EpochMs;
};

type OfferBase = {
  id: string;
  name: string;
  description: string;
  /** Needs satisfied per purchase, 0..1 each. Bounded by the rules. */
  satisfies: Partial<Record<Need, number>>;
  appealsTo: Archetype[];
  quality: number; // 0..1, derived from facilities + investment, not from the prompt
  unitCost: Coins;
  price: Coins;
  priceRange: [Coins, Coins];
  requiredFacilities: string[];
};

export type Product = OfferBase & { kind: 'product'; dailyOutput: number };
export type Service = OfferBase & { kind: 'service'; minutes: number; seats: number };

/** [P] key `report:{reportId}`. Public: owners and visitors can read why. */
export type ValidationReport = {
  v: 1;
  id: string;
  businessId: BusinessId | null;
  requestedBy: UserId;
  userDescription: string;
  inputHash: string;
  rulesVersion: number;
  model: string;
  /** The audit trail: every tool the compiler called and what it returned. */
  toolCalls: { tool: string; args: unknown; result: unknown }[];
  approved: { name: string; reason: string }[];
  rejected: { name: string; reason: string; needs: string[] }[];
  capacity: number;
  dailyUpkeep: Coins;
  attraction: number;
  createdAt: EpochMs;
};

/** [P] key `landmark:{objectId}`. Draws visitors without selling anything. */
export type Landmark = {
  v: 1;
  objectId: ObjectId;
  islandId: IslandId;
  ownerId: UserId;
  assetId: AssetId;
  /** Deterministic potential from size, investment, access and rarity. */
  potential: number;
  /** Realised popularity from actual visits; this is what attracts tourists. */
  popularity: number;
  visits: number;
};

// -------------------------------------------------------------- residents (C)

/** [C] hash `residents:{bucket}` field residentId (bucketed to stay under size limits). */
export type Resident = {
  v: 1;
  id: ResidentId;
  name: string;
  /** Seed for the procedural look (colors, hat, build). */
  look: number;
  archetype: Archetype;
  homeIslandId: IslandId;
  /** Where the resident is this slice. */
  location: IslandId;
  job: string;
  wallet: Coins;
  dailyIncome: Coins;
  /** 0..1 personality dials used by the utility function. */
  traits: { priceSensitivity: number; wanderlust: number; novelty: number; patience: number };
  needs: ResidentNeeds;
  satisfaction: number;
  memory: ResidentMemory;
  travel: ResidentTravel | null;
};

export type ResidentMemory = {
  /** Small bounded lists; oldest entries are dropped. */
  favorites: BusinessId[];
  lastVisits: { businessId: BusinessId; day: SimDay; satisfaction: number }[];
  /** A few notable moments, optionally narrated by an LLM. */
  highlights: { day: SimDay; text: string }[];
};

export type ResidentTravel = {
  from: IslandId;
  to: IslandId;
  reason: Need | 'landmark';
  departDay: SimDay;
  returnDay: SimDay;
};

// ---------------------------------------------------------------- economy (U)

/** [U] key `wallet:{userId}`. One wallet per user for the whole community. */
export type Wallet = {
  v: 1;
  userId: UserId;
  balance: Coins;
  /** Coins locked in open bids and generation holds. */
  held: Coins;
  lifetimeEarned: Coins;
  lifetimeSpent: Coins;
};

export type TransactionKind =
  | 'grant'
  | 'sale'
  | 'upkeep'
  | 'purchase'
  | 'market_sale'
  | 'bid_hold'
  | 'bid_release'
  | 'auction_settle'
  | 'generation_hold'
  | 'generation_refund'
  | 'treasury_fee'
  | 'sink';

/** [C] key `tx:{txId}` (write-once). The ledger is the audit trail. */
export type Transaction = {
  v: 1;
  id: TxId;
  kind: TransactionKind;
  from: UserId | 'residents' | 'mint' | `treasury:${IslandId}` | null;
  to: UserId | 'sink' | `treasury:${IslandId}` | null;
  amount: Coins;
  day: SimDay;
  ref: string | null;
  at: EpochMs;
};

/** [U] hash `revenue:{userId}:{day}` field businessId. */
export type RevenueReport = {
  businessId: BusinessId;
  islandId: IslandId;
  day: SimDay;
  gross: Coins;
  costOfGoods: Coins;
  upkeep: Coins;
  net: Coins;
  visitors: number;
  touristVisitors: number;
  avgSatisfaction: number;
};

/** [U] key `player:{userId}`. */
export type Player = {
  v: 1;
  id: UserId;
  username: string;
  joinedAt: EpochMs;
  islands: IslandId[];
  plots: PlotId[];
  businesses: BusinessId[];
  /** Counts toward population capacity only after real, sustained play. */
  qualified: boolean;
};

// ------------------------------------------------------------ marketplace (C)

export type ListingStatus = 'open' | 'sold' | 'cancelled';

/** [C] key `listing:{listingId}`, index zset `market:open`. */
export type MarketplaceListing = {
  v: 1;
  id: ListingId;
  sellerId: UserId;
  assetId: AssetId;
  /** What is being sold: the unique original or a number of license uses. */
  grant: { kind: 'original'; ownershipId: string } | { kind: 'license'; uses: number };
  price: Coins;
  status: ListingStatus;
  createdAt: EpochMs;
  soldTx: TxId | null;
};

/** [C] key `auction:{auctionId}`, index zset `auctions:ending` scored by endsAt. */
export type Auction = {
  v: 1;
  id: AuctionId;
  sellerId: UserId;
  assetId: AssetId;
  ownershipId: string;
  minBid: Coins;
  endsAt: EpochMs;
  status: 'open' | 'settled' | 'cancelled' | 'unsold';
  top: Bid | null;
  bidCount: number;
};

export type Bid = {
  id: string;
  auctionId: AuctionId;
  bidderId: UserId;
  amount: Coins;
  /** The hold transaction that locked the bidder's Coins. */
  holdTx: TxId;
  at: EpochMs;
};

// ------------------------------------------------------------------- news (C/U)

export type WorldEventKind =
  | 'business_opened'
  | 'record_sales'
  | 'became_famous'
  | 'landmark_installed'
  | 'shortage'
  | 'auction_won'
  | 'island_discovered'
  | 'plot_merged';

/** [C] zset `events` scored by time. Always generated from real state changes. */
export type WorldEvent = {
  id: string;
  kind: WorldEventKind;
  day: SimDay;
  at: EpochMs;
  islandId: IslandId | null;
  actorId: UserId | null;
  /** Structured facts; text is rendered client-side through i18n. */
  data: Record<string, string | number>;
};

/** [U] zset `inbox:{userId}` scored by time. */
export type Notification = {
  id: string;
  userId: UserId;
  eventId: string | null;
  kind: WorldEventKind | 'generation_done' | 'generation_failed' | 'license_decided';
  data: Record<string, string | number>;
  at: EpochMs;
  read: boolean;
};
