import type { GoldPack } from '../economy/goldPacks';
import type { VisitReason } from '../economy/feedback';
import type { AssetDef } from '../assets/catalog';
import type { CustomCategory } from '../assets/custom';
import type { FacilityCounts, FacilityKind, ValidationReport } from '../validation/business';
import type { PlacedObject } from '../world/islandGenerator';
import type { Claim } from '../world/land';
import type { EncodedGrid } from '../world/terrain';

/** Wire format of an island (one Reddit post = one island). */
export type IslandDTO = {
  /** Reddit post id (t3_...), or a dev id in standalone mode. */
  id: string;
  name: string;
  seed: number;
  grid: EncodedGrid;
  objects: PlacedObject[];
  /** Land bought by players. Missing on islands stored before land existed. */
  claims?: Claim[];
  latestBuild?: { objectId: string; builder: string; at: number };
  createdAt: number;
  /** Optimistic-concurrency / cache-busting revision. */
  revision: number;
  rulesVersion: number;
};

export type ViewerDTO = {
  userId: string | null;
  username: string | null;
  /** Present only where the viewer may play as test players (see testPlayers.ts): the slots, and the one in use (null = themselves). */
  testPlayers?: { slots: readonly number[]; active: number | null };
};

export type WalletDTO = {
  balance: number;
};

/** Premium currency used only to create assets. Never convertible to or from Coins. */
export type GoldDTO = {
  /** Zero when the daily design is available, otherwise its next UTC timestamp. */
  freeDesignAt?: number;
  balance: number;
  /** True while no real payment backend is connected (test balance). */
  sandbox: boolean;
  /** Packs that can be bought with Reddit Gold. Absent where purchases are not connected. */
  packs?: readonly GoldPack[];
};

export type InitResponse = {
  island: IslandDTO;
  viewer: ViewerDTO;
  /** Null for logged-out viewers. */
  wallet: WalletDTO | null;
  gold: GoldDTO | null;
  /** Ids of player-made designs the viewer may place. */
  owned: string[];
  /** Definitions of player-made assets on this island or owned by the viewer. */
  assets: AssetDef[];
  economy: EconomyDTO;
  board?: BoardDTO;
  tips?: TipsDTO;
  /** True when building is limited to land the player owns (always on Reddit). */
  landRules: boolean;
  /** Null for logged-out viewers. */
  loan: LoanDTO | null;
  /** Present when this request granted today's gift. */
  daily?: { amount: number; streak: number };
  /** Only for the first expanded game session of this player. */
  firstVisit?: true;
  serverTime: number;
};

export type ListingDTO = {
  id: string;
  asset: AssetDef;
  sellerId: string;
  sellerName: string;
  /** Coins for a permanent license to use the design. */
  price: number;
  createdAt: number;
  sales: number;
};

export type DesignSale = { at: number; price: number; fee: number; received: number };
export type DesignSales = { total: number; recorded: number; proceeds: number; recent: DesignSale[] };

export type MarketResponse = {
  listings: ListingDTO[];
  mySales: Record<string, DesignSales>;
  /** Which generator creates assets right now, and whether it is the mock. */
  generator: { name: string; isMock: boolean } | null;
};

export type CreateAssetRequest = { prompt: string; category: CustomCategory; name?: string; /** Ground size in tiles; omit to let the generator choose. */ footprint?: [number, number] };
export type CreateAssetResponse = { asset: AssetDef; gold: GoldDTO; charged: number };
export type FitAssetRequest = { assetId: string; footprint: [number, number] };
export type FitAssetResponse = { asset: AssetDef };
export type StudioSite = { islandId: string; x0: number; y0: number; w: number; d: number };
export type StudioJobDTO = {
  id: string;
  prompt: string;
  createdAt: number;
  status: 'queued' | 'generating' | 'ready' | 'failed';
  /** Where to show work in progress. Market orders and older receipts have no site. */
  site?: StudioSite;
  phase?: 'reviewing' | 'revising';
  /** The original order can be retried using this private receipt and its createdAt token. */
  canRetry?: boolean;
  result?: CreateAssetResponse;
  error?: ApiError;
};
export type ListAssetRequest = { assetId: string; price: number };
export type ListAssetResponse = { listing: ListingDTO };
export type ReportRequest = { assetId: string; reason: 'offensive' | 'sexual' | 'hate' | 'spam' | 'other' };
export type ReportResponse = { reported: true; /** True once enough players reported it to hide it for everyone. */ hiddenForAll: boolean };
export type BuyRequest = { listingId: string };
export type BuyResponse = { asset: AssetDef; wallet: WalletDTO; paid: number };

/** The client sends the whole edited area; the server re-validates all of it. */
export type SaveIslandRequest = {
  /** Revision the edit was based on (optimistic concurrency). */
  revision: number;
  grid: EncodedGrid;
  objects: PlacedObject[];
};

export type SaveIslandResponse = {
  island: IslandDTO;
  wallet: WalletDTO;
  /** Coins charged for this save. */
  charged: number;
};

export type BusinessDTO = {
  objectId: string;
  assetId: string;
  /** The player who owns or operates this place, or null for a public village building. */
  operatorId: string | null;
  operatorName: string | null;
  description: string;
  facilities: FacilityCounts;
  usableArea: number;
  usedArea: number;
  report: ValidationReport;
  /** False until the operator has had a description reviewed. */
  licensed: boolean;
  /** Whether the viewer may manage this building. */
  canOperate: boolean;
  /** Storeys the building has, how many it may have on its land, and what the next one costs (null at the top). */
  level: number;
  maxLevel: number;
  nextLevelCost: number | null;
  /** People hired, what each is paid a day, and the most that can be hired. */
  staff: number;
  staffWage: number;
  maxStaff: number;
  /** Bought-ahead stock per offer: what is left, and what one more batch holds and costs (null when the shelf is full or the item is free). */
  stock: { offerId: string; left: number; batchUnits: number; batchCost: number | null }[];
  stockDiscountPercent: number;
};
export type BusinessResponse = { business: BusinessDTO; wallet?: WalletDTO; /** Present when the action changed the island (a floor was added). */ island?: IslandDTO; interpreter: { name: string; isMock: boolean } };
export type FacilityRequest = { objectId: string; kind: FacilityKind; delta: 1 | -1 };
export type ValidateRequest = { objectId: string; description: string };
export type PriceRequest = { objectId: string; offerId: string; price: number };

/** One building or landmark in the island's books. */
export type PlaceDTO = {
  objectId: string;
  name: string;
  operatorId: string | null;
  operatorName: string | null;
  /** Sells something (as opposed to a pure landmark). */
  licensed: boolean;
  /** Opened within the last two days: residents are curious about it. */
  isNew: boolean;
  attraction: number;
  visitorsToday: number;
  salesToday: number;
  /** The same counts from the last closed day (0 when there was none). */
  visitorsYesterday: number;
  salesYesterday: number;
  firstSale?: { at: number; name: string; price: number };
  recentSales: { seq: number; at: number; name: string; price: number }[];
  revenueToday: number;
  /** Takings of the last closed day (0 when there was none). */
  revenueYesterday: number;
  /** Stars the shop has earned, 1 to 5 (see shared/economy/grades.ts). */
  grade: number;
  /** Guests served since the last star, up to what the next one asks for. */
  gradeProgress: number;
  /** Guests the next star asks for, and what moving up costs. Null at the top grade. */
  gradeNeed: number | null;
  gradeCost: number | null;
  /** Revenue minus cost of goods and upkeep. */
  netToday: number;
  netYesterday: number | null;
  /** What the place calls itself once it sells something. */
  label: string | null;
  /** A home, school, clinic or hall, and how many residents the island has because of it. */
  community: 'housing' | 'school' | 'health' | 'civic' | null;
  residents: number;
  /** Residents the island has today because this place was busy yesterday (see FAME in sim.ts). */
  fame: number;
  /** Guests that fit at the same time. */
  capacity: number;
  /** Storeys, the most it may have, and what the next one costs (null when it cannot grow). */
  floors: number;
  maxFloors: number;
  nextFloorCost: number | null;
  /** People working here. */
  staff: number;
  /** Service quality, 0..1. */
  quality: number;
  /** Extra pull from what stands nearby (landmarks, busy neighbours), 0..30 points. */
  boost: number;
  /** The neighbours that give it, strongest first. */
  boostFrom: string[];
  /** Distance-weighted visits to nearby places on the last completed day. */
  districtVisits: number;
  /** Landscape score and share of the residential catchment connected by land, in percent. */
  scenery: number;
  reachableHomes: number;
  /** Largest percentage reduction in an offer's appeal from available local substitutes. */
  localCompetition: number;
  wordOfMouth: number;
  customerFeedback: { reason: VisitReason; count: number }[];
  /** What is sold here and for how much. Public: anyone may look. */
  offers: { id: string; name: string; mode: 'product' | 'service' | 'admission'; price: number; /** Where the price sits in its allowed range: 0 lowest, 1 highest. */ dear: number; dailyLimit: number; soldToday: number }[];
};

export type VisitDTO = { stayedHome?: boolean; reason?: VisitReason; skippedId?: string; seq: number; slice: number; resident: number; objectId: string; offer: string | null; price: number };

/** One owner on the island's ranking. */
export type RankDTO = { userId: string; name: string; places: number; /** Net income of all their places today. */ today: number; /** Everything their places ever paid them on this island. */ total: number };

export type EconomyDTO = {
  population: number;
  day: number;
  /** What kind of day it is on the island today and tomorrow (see sim.ts ISLAND_EVENTS). */
  event: string;
  tomorrow: string;
  /** Owners by what they earned today, best first. */
  ranking: RankDTO[];
  ownerNet: Record<string, { today: number; yesterday: number | null; revenue: number; costs: number }>;
  places: PlaceDTO[];
  /** The latest real visits, oldest first (replayed by the client as walking residents). */
  recent: VisitDTO[];
  nextSliceInMs: number;
};

/** One of today's requests, as it stands for the viewer. */
export type BoardRequestDTO = { id: 'build' | 'visitors' | 'sales' | 'profit' | 'busiest' | 'variety'; target: number; progress: number; reward: number; claimed: boolean };

/** What the island and the viewer are working towards (see shared/economy/progress.ts). */
export type BoardDTO = {
  /** Index into ISLAND_LEVELS: what the island has become. It never goes back. */
  level: number;
  /** The most residents the island has had. */
  peak: number;
  population: number;
  /** Founders' grants the viewer may collect: levels reached while they ran a place here. */
  grants: { level: number; amount: number }[];
  /** Today's requests. Empty for logged-out viewers. */
  requests: BoardRequestDTO[];
  /** Paid once when all three requests are met. */
  bonus: { amount: number; claimed: boolean };
  day: number;
  /** Until the island day ends and new requests are asked. */
  resetsInMs: number;
};
/** Coins waiting in the tip jars of the viewer's shops, by object id (see TIPS in shared/economy/progress.ts). */
export type TipsDTO = Record<string, number>;
export type TipsCollectResponse = { tips: TipsDTO; wallet: WalletDTO; paid: number };

export type GradeResponse = { economy: EconomyDTO; wallet: WalletDTO; paid: number; grade: number };

export type BoardClaimRequest = { what?: 'request' | 'bonus' | 'grant'; id?: string; level?: number };
export type BoardClaimResponse = { board: BoardDTO; wallet: WalletDTO; paid: number };

export type EconomyResponse = { economy: EconomyDTO; board?: BoardDTO; tips?: TipsDTO; wallet: WalletDTO | null; loan?: LoanDTO; /** The island's current revision, so a client notices what others built or bought. */ revision?: number };

/** The viewer's loan from the island bank. */
export type LoanDTO = { owed: number; limit: number; step: number; interestPercentPerDay: number; /** Share of business income that goes to the bank while a loan is open. */ withheldPercent: number };
export type LoanRequest = { amount?: number };
export type LoanResponse = { wallet: WalletDTO; loan: LoanDTO };

export type BuyLandRequest = { revision: number; x0: number; y0: number; w: number; d: number; expectedPrice?: number };
export type BuyLandResponse = { island: IslandDTO; wallet: WalletDTO; paid: number };
export type BuildingTradeResponse = { island: IslandDTO; wallet: WalletDTO; paid: number };
export type LandParcelDTO = { claim: Claim; appraisal: number; canList: boolean; restriction?: string; includedObjects: number };
export type LandMarketResponse = { revision: number; parcels: LandParcelDTO[] };
export type LandQuoteResponse = { revision: number; price: number; appraisal: number };

export type ApiError = {
  status: 'error';
  code:
    | 'no_post'
    | 'not_found'
    | 'bad_request'
    | 'internal'
    | 'unauthorized'
    | 'conflict'
    | 'invalid_edit'
    | 'insufficient_funds'
    | 'insufficient_gold'
    | 'daily_used'
    | 'forbidden'
    | 'generation_failed';
  /** Human-readable details for invalid edits. */
  details?: string[];
  message: string;
};
